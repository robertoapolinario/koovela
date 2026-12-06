import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { defaultHours, GW_TOKEN, ownerHeaders, startWorkforceEnv, SVC_TOKEN, TINY_PNG, type WorkforceEnv } from './__tests__/workforce-env.ts';
import { tenancySyncConsumer } from './branch-hours-view.ts';
import { workforcePlugin } from './plugin.ts';
import { expirePendingTimeOff } from './time-off/time-off.ts';

let env: WorkforceEnv;

beforeAll(async () => {
  env = await startWorkforceEnv();
});
afterAll(async () => env?.stop());

async function buildApp(overrides: { countFuture?: number; countOnDate?: number; comboSteps?: string[] | null } = {}) {
  const app = Fastify({ genReqId: () => newId() });
  await app.register(workforcePlugin, {
    db: env.spaces.platform,
    spaces: env.spaces,
    ports: {
      ...env.ports,
      catalog: {
        getComboStepServiceIds: async () => overrides.comboSteps ?? null,
      },
      appointments: {
        countFutureForProfessional: async () => overrides.countFuture ?? 0,
        countOnDate: async () => overrides.countOnDate ?? 0,
      },
    },
    store: env.store,
    cdnBaseUrl: 'https://cdn.koovela.com',
    maxBytes: 5_000_000,
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
    releaseOn: () => true,
  });
  return app;
}

describe('workforce — integração US1..US8 (contratos HTTP, MySQL real e eventos)', () => {
  it('US1+US2+US8: cria colaborador com/sem convite, exige etapas do combo, bloqueia escala sobreposta entre filiais, calcula work-intervals UTC e encerra vínculo', async () => {
    const tenantId = await env.provision();
    const { businessId, branchIds, slug } = await env.seedBusiness(tenantId, {
      branches: [
        { name: 'Matriz SP', timezone: 'America/Sao_Paulo' },
        { name: 'Filial Manaus', timezone: 'America/Manaus', hours: defaultHours('America/Manaus') },
      ],
    });
    const b1 = branchIds[0]!;
    const b2 = branchIds[1]!;
    const s1 = newId();
    const s2 = newId();
    const comboId = newId();
    const app = await buildApp({ comboSteps: [s1, s2] });

    // Sem e-mail -> agendável imediatamente, sem convite
    const beforeInvites = env.invites.length;
    const createNoEmail = await app.inject({
      method: 'POST',
      url: '/v1/tenant/professionals',
      headers: ownerHeaders(tenantId),
      payload: {
        business_id: businessId,
        display_name: 'Maria Corte',
        engagement_kind: 'commissioned',
        start_date: '2026-07-01',
        branch_ids: [b1],
        specialties: ['Corte'],
      },
    });
    expect(createNoEmail.statusCode).toBe(201);
    expect(env.invites.length).toBe(beforeInvites);
    const pro = createNoEmail.json();
    expect(pro).toMatchObject({ state: 'active', has_app_access: false, recipient_state: 'pending' });

    // Com e-mail -> dispara convite via identity
    const createWithEmail = await app.inject({
      method: 'POST',
      url: '/v1/tenant/professionals',
      headers: ownerHeaders(tenantId),
      payload: {
        business_id: businessId,
        display_name: 'João Convite',
        email: 'joao@sintetico.test',
        engagement_kind: 'clt',
        start_date: '2026-07-01',
        branch_ids: [b1, b2],
      },
    });
    expect(createWithEmail.statusCode).toBe(201);
    expect(createWithEmail.json().recipient_state).toBe('split_risk');
    expect(env.invites.some((i) => i.email === 'joao@sintetico.test')).toBe(true);
    const pro2 = createWithEmail.json();

    // Serviços e combo: falta etapa s2 -> 422
    const badCombo = await app.inject({
      method: 'PUT',
      url: `/v1/tenant/professionals/${pro.professional_id}/services`,
      headers: ownerHeaders(tenantId),
      payload: {
        items: [
          { item_kind: 'service', item_id: s1 },
          { item_kind: 'combo', item_id: comboId },
        ],
      },
    });
    expect(badCombo.statusCode).toBe(422);

    // Combo válido com s1 + s2 + override de preço e duração
    const goodCombo = await app.inject({
      method: 'PUT',
      url: `/v1/tenant/professionals/${pro.professional_id}/services`,
      headers: ownerHeaders(tenantId),
      payload: {
        items: [
          { item_kind: 'service', item_id: s1, duration_min: 45, price: { amount_cents: 8000, currency: 'BRL' } },
          { item_kind: 'service', item_id: s2 },
          { item_kind: 'combo', item_id: comboId },
        ],
      },
    });
    expect(goodCombo.statusCode).toBe(200);
    expect(goodCombo.json().items).toHaveLength(3);

    // Escala na filial SP: 08:00..19:00 passa do horário da filial (09:00..18:00) -> avisa outside_opening_hours=true
    const sched1 = await app.inject({
      method: 'POST',
      url: `/v1/tenant/professionals/${pro2.professional_id}/schedules`,
      headers: ownerHeaders(tenantId),
      payload: {
        branch_id: b1,
        valid_from: '2026-07-06',
        intervals: [{ weekday: 1, start: '08:00', end: '19:00' }],
      },
    });
    expect(sched1.statusCode).toBe(201);
    expect(sched1.json().outside_opening_hours).toBe(true);

    // D52: tentar escala no mesmo horário em outra filial (b2) -> 409 workforce.schedule_overlap
    const schedOverlap = await app.inject({
      method: 'POST',
      url: `/v1/tenant/professionals/${pro2.professional_id}/schedules`,
      headers: ownerHeaders(tenantId),
      payload: {
        branch_id: b2,
        valid_from: '2026-07-06',
        intervals: [{ weekday: 1, start: '14:00', end: '17:00' }],
      },
    });
    expect(schedOverlap.statusCode).toBe(409);

    // API interna work-intervals retorna interseção UTC exata em SP (-03:00): 09:00..18:00 local = 12:00Z..21:00Z
    const wi = await app.inject({
      method: 'GET',
      url: `/v1/internal/workforce/professionals/${pro2.professional_id}/work-intervals?branch_id=${b1}&from=2026-07-06T00:00:00Z&to=2026-07-07T00:00:00Z`,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId },
    });
    expect(wi.statusCode).toBe(200);
    expect(wi.json().intervals).toEqual([{ start: '2026-07-06T12:00:00.000Z', end: '2026-07-06T21:00:00.000Z' }]);

    // API interna eligible-professionals lista ativos na filial habilitados no item com duração customizada
    const eligible = await app.inject({
      method: 'GET',
      url: `/v1/internal/workforce/eligible-professionals?branch_id=${b1}&item_kind=service&item_id=${s1}`,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId },
    });
    expect(eligible.statusCode).toBe(200);
    expect(eligible.json().items.map((x: { professional_id: string }) => x.professional_id)).toContain(pro.professional_id);

    // Vitrine pública (/v1/public/:slug/professionals) nunca vaza vínculo nem comissão
    const pub = await app.inject({
      method: 'GET',
      url: `/v1/public/${slug}/professionals?service_id=${s1}`,
      headers: ownerHeaders(tenantId),
    });
    expect(pub.statusCode).toBe(200);
    expect(pub.json().items).toHaveLength(1);
    expect(pub.json().items[0]).toMatchObject({ professional_id: pro.professional_id, display_name: 'Maria Corte' });
    expect(pub.json().items[0]).not.toHaveProperty('engagement_kind');

    // Encerrar vínculo (simula person_id vinculado -> revoga papel no identity + emite no_active_professionals se filial zerar)
    const personId = newId();
    await env.spaces.tenant(tenantId).updateTable('workforce_professional').set({ person_id: uuidToBin(personId) }).where('professional_id', '=', uuidToBin(pro.professional_id)).execute();
    const ended = await app.inject({
      method: 'POST',
      url: `/v1/tenant/professionals/${pro.professional_id}/end`,
      headers: ownerHeaders(tenantId),
      payload: { end_date: '2026-08-01' },
    });
    expect(ended.statusCode).toBe(200);
    expect(ended.json().state).toBe('ended');
    expect(env.revokedRoles.some((r) => r.personId === personId)).toBe(true);

    // Transição histórica imutável: trocar pro2 para PJ registra histórico
    const switched = await app.inject({
      method: 'PATCH',
      url: `/v1/tenant/professionals/${pro2.professional_id}`,
      headers: ownerHeaders(tenantId),
      payload: { engagement_kind: 'pj', engagement_effective_from: '2026-08-01' },
    });
    expect(switched.statusCode).toBe(200);
    expect(switched.json().engagement_kind).toBe('pj');
    const histRows = await env.spaces.tenant(tenantId).selectFrom('workforce_engagement_history').selectAll().where('professional_id', '=', uuidToBin(pro2.professional_id)).execute();
    expect(histRows).toHaveLength(2);

    await app.close();
  });

  it('US3+US4: folgas mascaram motivo para recepção, aprovam e vencem no job; trocas bloqueiam quando há agendamentos pendentes', async () => {
    const tenantId = await env.provision();
    const { businessId, branchIds } = await env.seedBusiness(tenantId);
    const branchId = branchIds[0]!;
    const accA = newId();
    const accB = newId();

    const app = await buildApp({ countOnDate: 2 });
    const p1 = (
      await app.inject({
        method: 'POST',
        url: '/v1/tenant/professionals',
        headers: ownerHeaders(tenantId),
        payload: { business_id: businessId, branch_ids: [branchId], display_name: 'Pro A', engagement_kind: 'commissioned', start_date: '2026-07-01' },
      })
    ).json();
    const p2 = (
      await app.inject({
        method: 'POST',
        url: '/v1/tenant/professionals',
        headers: ownerHeaders(tenantId),
        payload: { business_id: businessId, branch_ids: [branchId], display_name: 'Pro B', engagement_kind: 'commissioned', start_date: '2026-07-01' },
      })
    ).json();

    await env.spaces.tenant(tenantId).updateTable('workforce_professional').set({ person_id: uuidToBin(accA) }).where('professional_id', '=', uuidToBin(p1.professional_id)).execute();
    await env.spaces.tenant(tenantId).updateTable('workforce_professional').set({ person_id: uuidToBin(accB) }).where('professional_id', '=', uuidToBin(p2.professional_id)).execute();

    // Colaborador A pede folga com motivo privado
    const reqTo = await app.inject({
      method: 'POST',
      url: '/v1/tenant/time-off',
      headers: ownerHeaders(tenantId, { roles: ['professional'], branchScope: [branchId], accountId: accA }),
      payload: { starts_at: '2026-07-10T13:00:00Z', ends_at: '2026-07-10T16:00:00Z', kind: 'absence', reason: 'Consulta médica confidencial' },
    });
    expect(reqTo.statusCode).toBe(201);
    const toId = reqTo.json().time_off_id;

    // Recepção lista folgas mas NÃO vê o motivo
    const recepList = await app.inject({
      method: 'GET',
      url: '/v1/tenant/time-off',
      headers: ownerHeaders(tenantId, { roles: ['receptionist'], branchScope: [branchId] }),
    });
    expect(recepList.statusCode).toBe(200);
    expect(recepList.json().items[0].reason).toBeNull();

    // Gerente aprova folga -> outbox não contém motivo privado
    const dec = await app.inject({
      method: 'POST',
      url: `/v1/tenant/time-off/${toId}/decision`,
      headers: ownerHeaders(tenantId, { roles: ['manager'], branchScope: [branchId] }),
      payload: { decision: 'approve' },
    });
    expect(dec.statusCode).toBe(200);
    expect(dec.json().state).toBe('approved');
    const outRows = await env.spaces.tenant(tenantId).selectFrom('workforce_outbox').selectAll().execute();
    expect(JSON.stringify(outRows)).not.toContain('Consulta médica confidencial');

    const toCheckHit = await app.inject({
      method: 'GET',
      url: `/v1/internal/workforce/professionals/${p1.professional_id}/time-off/check?from=2026-07-10T14:00:00Z&to=2026-07-10T15:00:00Z`,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId },
    });
    expect(toCheckHit.statusCode).toBe(200);
    expect(toCheckHit.json().has_conflict).toBe(true);
    expect(toCheckHit.json().items[0]).toMatchObject({ time_off_id: toId, state: 'approved' });

    // Job vence pedidos vencidos automaticamente
    await env.spaces.tenant(tenantId).insertInto('workforce_time_off').values({
      time_off_id: uuidToBin(newId()),
      professional_id: uuidToBin(p1.professional_id),
      starts_at: new Date('2026-06-01T10:00:00Z'),
      ends_at: new Date('2026-06-01T12:00:00Z'),
      all_day: false,
      kind: 'day_off',
      reason: null,
      decision_reason: null,
      state: 'requested',
      requested_by: uuidToBin(accA),
      decided_by: null,
      decided_at: null,
    }).execute();
    expect(await expirePendingTimeOff(env.spaces.tenant(tenantId), tenantId, new Date('2026-07-01T00:00:00Z'))).toBe(1);

    // Troca de turno: A propõe -> B aceita -> Gerente tenta aprovar com 2 agendamentos pendentes -> 409
    const swap = (
      await app.inject({
        method: 'POST',
        url: '/v1/tenant/shift-swaps',
        headers: ownerHeaders(tenantId, { roles: ['professional'], branchScope: [branchId], accountId: accA }),
        payload: { branch_id: branchId, peer_id: p2.professional_id, date_a: '2026-07-15', date_b: '2026-07-16' },
      })
    ).json();
    const accepted = await app.inject({
      method: 'POST',
      url: `/v1/tenant/shift-swaps/${swap.swap_id}/accept`,
      headers: ownerHeaders(tenantId, { roles: ['professional'], branchScope: [branchId], accountId: accB }),
    });
    expect(accepted.json().state).toBe('peer_accepted');
    const blockedApprove = await app.inject({
      method: 'POST',
      url: `/v1/tenant/shift-swaps/${swap.swap_id}/approve`,
      headers: ownerHeaders(tenantId, { roles: ['manager'], branchScope: [branchId] }),
    });
    expect(blockedApprove.statusCode).toBe(409);

    await app.close();
  });

  it('US5+US6+US7+Solo: base exclusiva do dono (D17), simulação igual à cotação interna, extrato /v1/pro restrito ao próprio, foto com consentimento e onboarding solo', async () => {
    const tenantId = await env.provision();
    const { businessId, branchIds } = await env.seedBusiness(tenantId);
    const branchId = branchIds[0]!;
    const proAcc = newId();
    const app = await buildApp();

    // Consumidor solo onboarding cria colaborador automático idempotente
    const consumer = tenancySyncConsumer(() => env.spaces, () => env.ports);
    const soloBiz = newId();
    const soloBr = newId();
    const soloPerson = newId();
    const ev = createEnvelope({
      event_type: 'tenancy.client.onboarded.v1',
      tenant_id: tenantId,
      actor: { type: 'system', id: 'tenancy' },
      correlation_id: newId(),
      data: { path: 'solo', business_id: soloBiz, branch_id: soloBr, person_id: soloPerson, display_name: 'Ana Solo', slug: 'ana-solo', vertical_code: 'nails', price_display: 'public' },
    });
    expect(await consumer.handle(env.spaces.platform, ev)).toBe('applied');
    expect(await consumer.handle(env.spaces.platform, ev)).toBe('duplicate');

    const pro = (
      await app.inject({
        method: 'POST',
        url: '/v1/tenant/professionals',
        headers: ownerHeaders(tenantId),
        payload: { business_id: businessId, branch_ids: [branchId], display_name: 'Paula Comissão', engagement_kind: 'commissioned', start_date: '2026-07-01' },
      })
    ).json();
    await env.spaces.tenant(tenantId).updateTable('workforce_professional').set({ person_id: uuidToBin(proAcc) }).where('professional_id', '=', uuidToBin(pro.professional_id)).execute();

    // D17: gerente tentando alterar base de comissão recebe 403
    const mgrSettings = await app.inject({
      method: 'PUT',
      url: '/v1/tenant/commission/settings',
      headers: ownerHeaders(tenantId, { roles: ['manager'], branchScope: [branchId] }),
      payload: { business_id: businessId, base: 'full' },
    });
    expect(mgrSettings.statusCode).toBe(403);

    // Dono configura base=discounted, deduct_payment_fees=true e regra 4000 bps (40%)
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/v1/tenant/commission/settings',
          headers: ownerHeaders(tenantId),
          payload: { business_id: businessId, base: 'discounted', deduct_payment_fees: true },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/tenant/commission/rules',
          headers: ownerHeaders(tenantId),
          payload: { business_id: businessId, level: 'business', rate_bps: 4000 },
        })
      ).statusCode,
    ).toBe(200);

    const svcId = newId();
    const quotePayload = {
      professional_id: pro.professional_id,
      service_id: svcId,
      full_price: { amount_cents: 10_000, currency: 'BRL' },
      discount: { amount_cents: 1_000, currency: 'BRL' },
      payment_fees: { amount_cents: 500, currency: 'BRL' },
    };
    const simRes = await app.inject({ method: 'POST', url: '/v1/tenant/commission/simulate', headers: ownerHeaders(tenantId), payload: quotePayload });
    const intRes = await app.inject({ method: 'POST', url: '/v1/internal/workforce/commission/quote', headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId }, payload: quotePayload });
    expect(simRes.statusCode).toBe(200);
    expect(intRes.statusCode).toBe(200);
    expect(simRes.json()).toEqual(intRes.json());
    expect(simRes.json().base.amount_cents).toBe(8500);
    expect(simRes.json().commission.amount_cents).toBe(3400);

    // Lançamento de comissão e consulta /v1/pro/commissions (apenas próprios)
    await env.spaces.tenant(tenantId).insertInto('workforce_commission_entry').values({
      entry_id: uuidToBin(newId()),
      professional_id: uuidToBin(pro.professional_id),
      business_id: uuidToBin(businessId),
      branch_id: uuidToBin(branchId),
      appointment_id: uuidToBin(newId()),
      service_id: uuidToBin(svcId),
      kind: 'earning',
      status: 'confirmed',
      base_cents: 8500n,
      amount_cents: 3400n,
      currency: 'BRL',
      rate_bps: 4000,
      rule_version_id: null,
      settings_version_id: null,
      reason: null,
      occurred_at: new Date(),
    }).execute();

    const myComm = await app.inject({
      method: 'GET',
      url: '/v1/pro/commissions?period=month',
      headers: ownerHeaders(tenantId, { roles: ['professional'], branchScope: [branchId], accountId: proAcc }),
    });
    expect(myComm.statusCode).toBe(200);
    expect(myComm.json().total_confirmed.amount_cents).toBe(3400);

    // US7: upload de foto exige consent=true e grava URL sem EXIF
    const boundary = '----koovelaboundary';
    const mp = (consent: string) =>
      Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="consent"\r\n\r\n${consent}\r\n`),
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="foto.png"\r\nContent-Type: image/png\r\n\r\n`),
        TINY_PNG,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
    const noConsent = await app.inject({
      method: 'POST',
      url: '/v1/pro/profile/photo',
      headers: { ...ownerHeaders(tenantId, { roles: ['professional'], branchScope: [branchId], accountId: proAcc }), 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: mp('false'),
    });
    expect(noConsent.statusCode).toBe(422);

    const withConsent = await app.inject({
      method: 'POST',
      url: '/v1/pro/profile/photo',
      headers: { ...ownerHeaders(tenantId, { roles: ['professional'], branchScope: [branchId], accountId: proAcc }), 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: mp('true'),
    });
    expect(withConsent.statusCode).toBe(200);
    expect(withConsent.json().photo_url).toContain('cdn.koovela.com');
    expect(env.store.keys.length).toBeGreaterThan(0);

    await app.close();
  });
});

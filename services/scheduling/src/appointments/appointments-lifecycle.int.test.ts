import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isEnvelope } from '@koovela/platform-crypto';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import {
  CancelMyAppointmentResponse,
  ConfirmMyAppointmentResponse,
  CreateDraftAppointmentResponse,
  GetMyAppointmentResponse,
  ListMyAppointmentsResponse,
  RescheduleMyAppointmentResponse,
} from '@koovela/sdk/zod/appointments';
import { GW_TOKEN, ownerHeaders, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { testNoteCrypto } from '../crypto.ts';
import { schedulingPlugin } from '../plugin.ts';
import { consumerIndexTenancyConsumer } from '../projections/consumer-index.ts';
import { expireAppointmentDrafts } from './expire.ts';
import { consumerDeactivatedConsumer } from './on-consumer-deactivated.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
}, 300_000);

afterAll(async () => {
  await env?.stop();
});

function consumerHeaders(consumerId: string, tenantId?: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
    [ACTOR_HEADER]: encodeActor({
      kind: 'consumer',
      subject_id: consumerId,
      session_id: newId(),
      auth_time: Math.floor(Date.now() / 1000),
    }),
    ...(tenantId ? { [TENANT_HEADER]: tenantId } : {}),
    [ROLES_HEADER]: 'consumer',
  };
}

describe('US1/US2/US3: ciclo do consumidor (rascunho -> confirmar -> meus agendamentos -> reagendar -> cancelar -> expirar -> LGPD)', () => {
  it('cobre jornada J1, sigilo de endereço e nota cifrada, ICS, limite 5 futuros, expiração e desativação', async () => {
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const serviceId = newId();
    const svId = newId();
    const bpvId = newId();
    const pro1 = newId();
    const pro2 = newId();
    const consumerId = newId();
    const otherConsumer = newId();

    env.state.businessesByTenant.set(tenantId, [
      {
        business_id: businessId,
        name: 'Studio Bela',
        slug: 'studio-bela',
        state: 'published',
        vertical_code: 'beauty',
        cluster: 'beauty',
        category: 'hair',
        health_restrictions: false,
        price_display: 'public',
        branches: [
          {
            branch_id: branchId,
            name: 'Unidade Paulista',
            timezone: 'America/Sao_Paulo',
            state: 'active',
            address_full: 'Av. Paulista, 1000 - Bela Vista',
            neighborhood: 'Bela Vista',
            geo_point: { lat: -23.561, lng: -46.655 },
          },
        ],
      },
    ]);
    env.state.branchHours.set(branchId, {
      timezone: 'America/Sao_Paulo',
      version: 1,
      weekly: [{ weekday: 1, intervals: [{ start: '08:00', end: '20:00' }] }],
      exceptions: [],
    });
    env.state.services.set(serviceId, {
      service_id: serviceId,
      service_version_id: svId,
      branch_price_version_id: bpvId,
      name: 'Corte Premium',
      duration_min: 30,
      prep_min: 0,
      cleanup_min: 0,
      price_kind: 'fixed',
      price: { amount_cents: 8000n, currency: 'BRL' },
      visibility: 'public',
    });
    env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
      {
        professional_id: pro1,
        person_id: null,
        display_name: 'Ana',
        duration_min: null,
        valid_from: '2026-01-01T00:00:00Z',
        override_version_id: newId(),
        price: { amount_cents: 9500n, currency: 'BRL' },
      },
      {
        professional_id: pro2,
        person_id: null,
        display_name: 'Bia',
        duration_min: null,
        valid_from: '2026-01-01T00:00:00Z',
      },
    ]);
    for (const p of [pro1, pro2]) {
      env.state.workIntervalsByProBranch.set(`${p}:${branchId}`, {
        version: 'v1',
        intervals: [{ start: '2026-08-10T11:00:00.000Z', end: '2026-08-10T22:00:00.000Z' }],
      });
    }

    let currentNow = new Date('2026-08-10T10:00:00.000Z');
    const app: FastifyInstance = Fastify({ genReqId: () => newId() });
    await app.register(schedulingPlugin, {
      db: env.spaces.platform,
      spaces: env.spaces,
      ports: env.ports,
      redis: async () => env.redis,
      crypto: testNoteCrypto(),
      gatewayToken: GW_TOKEN,
      serviceToken: SVC_TOKEN,
      releaseOn: () => true,
      releaseAppointmentsOn: () => true,
      now: () => currentNow,
    });

    // 1. Draft RASCUNHO esconde endereço completo e congela preço do profissional (9500)
    const draftRes = await app.inject({
      method: 'POST',
      url: '/v1/public/studio-bela/appointments',
      headers: { ...consumerHeaders(consumerId, tenantId), 'idempotency-key': newId() },
      payload: {
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: pro1,
        start: '2026-08-10T12:00:00.000Z',
        src: 'direct',
        channel: 'consumer_web',
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const draft = CreateDraftAppointmentResponse.parse(draftRes.json());
    expect(draft.state).toBe('RASCUNHO');
    expect(draft.branch?.address_full).toBeNull();
    expect(draft.price?.amount_cents).toBe(9500);
    expect(draft.hold_expires_at).not.toBeNull();

    // Outra pessoa não enxerga
    const intruderRes = await app.inject({
      method: 'GET',
      url: `/v1/consumer/appointments/${draft.appointment_id}`,
      headers: consumerHeaders(otherConsumer),
    });
    expect(intruderRes.statusCode).toBe(404);

    // 2. Confirmar com nota sensível -> CONFIRMADO + nota cifrada no banco + endereço revelado
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${draft.appointment_id}/confirm`,
      headers: { ...consumerHeaders(consumerId), 'idempotency-key': newId() },
      payload: { note: 'Alergia a amônia' },
    });
    expect(confirmRes.statusCode).toBe(200);
    const confirmed = ConfirmMyAppointmentResponse.parse(confirmRes.json());
    expect(confirmed.state).toBe('CONFIRMADO');
    expect(confirmed.branch?.address_full).toBe('Av. Paulista, 1000 - Bela Vista');
    expect(confirmed.allowed_actions).toEqual(['reschedule', 'cancel', 'add_to_calendar']);

    const dbRow = await env.spaces
      .tenant(tenantId)
      .selectFrom('scheduling_appointment')
      .select(['note'])
      .where('appointment_id', '=', uuidToBin(draft.appointment_id))
      .executeTakeFirstOrThrow();
    expect(dbRow.note).toBeTruthy();
    expect(isEnvelope(dbRow.note!)).toBe(true);
    expect(dbRow.note).not.toContain('Alergia');

    // Equipe da mesma filial lê a nota decifrada
    const staffDetailRes = await app.inject({
      method: 'GET',
      url: `/v1/tenant/appointments/${draft.appointment_id}`,
      headers: ownerHeaders(tenantId, { roles: ['manager'], branchScope: [branchId] }),
    });
    expect(staffDetailRes.statusCode).toBe(200);
    expect(staffDetailRes.json().note).toBe('Alergia a amônia');

    // 3. Listagem Meus agendamentos + ICS
    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/consumer/appointments?scope=upcoming',
      headers: consumerHeaders(consumerId),
    });
    expect(listRes.statusCode).toBe(200);
    const listParsed = ListMyAppointmentsResponse.parse(listRes.json());
    expect(listParsed.items).toHaveLength(1);

    const icsRes = await app.inject({
      method: 'GET',
      url: `/v1/consumer/appointments/${draft.appointment_id}/ics`,
      headers: consumerHeaders(consumerId),
    });
    expect(icsRes.statusCode).toBe(200);
    expect(icsRes.headers['content-type']).toContain('text/calendar');
    expect(icsRes.body).toContain('BEGIN:VCALENDAR');
    expect(icsRes.body).toContain('Av. Paulista');

    // 4. Remarcação atômica -> antigo REAGENDADO, novo CONFIRMADO com versões congeladas
    const reschedRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${draft.appointment_id}/reschedule`,
      headers: { ...consumerHeaders(consumerId), 'idempotency-key': newId() },
      payload: { start: '2026-08-10T13:00:00.000Z', professional_id: pro2 },
    });
    expect(reschedRes.statusCode).toBe(200);
    const rescheduled = RescheduleMyAppointmentResponse.parse(reschedRes.json());
    expect(rescheduled.state).toBe('CONFIRMADO');
    expect(rescheduled.rescheduled_from_id).toBe(draft.appointment_id);
    expect(rescheduled.frozen?.service_version_id).toBe(svId);

    const oldAfterResched = GetMyAppointmentResponse.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/consumer/appointments/${draft.appointment_id}`,
          headers: consumerHeaders(consumerId),
        })
      ).json(),
    );
    expect(oldAfterResched.state).toBe('REAGENDADO');

    // 5. Suspensão de tenant altera allowed_actions no índice global
    const tenancyConsumer = consumerIndexTenancyConsumer(() => env.spaces);
    await tenancyConsumer.handle(null, {
      event_id: newId(),
      event_type: 'tenancy.tenant.suspended.v1',
      version: 1,
      occurred_at: currentNow.toISOString(),
      tenant_id: tenantId,
      actor: { type: 'system', id: 'sys' },
      correlation_id: newId(),
      data: {},
    });
    const listSuspended = ListMyAppointmentsResponse.parse(
      (await app.inject({ method: 'GET', url: '/v1/consumer/appointments?scope=upcoming', headers: consumerHeaders(consumerId) })).json(),
    );
    expect(listSuspended.items[0]?.establishment_unavailable).toBe(true);
    expect(listSuspended.items[0]?.allowed_actions).toEqual(['cancel']);

    await tenancyConsumer.handle(null, {
      event_id: newId(),
      event_type: 'tenancy.tenant.reactivated.v1',
      version: 1,
      occurred_at: currentNow.toISOString(),
      tenant_id: tenantId,
      actor: { type: 'system', id: 'sys' },
      correlation_id: newId(),
      data: {},
    });

    // 6. Cancelar agendamento remarcado libera vaga e decrementa saldo futuro
    const cancelRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${rescheduled.appointment_id}/cancel`,
      headers: { ...consumerHeaders(consumerId), 'idempotency-key': newId() },
      payload: { reason: 'Imprevisto' },
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(CancelMyAppointmentResponse.parse(cancelRes.json()).state).toBe('CANCELADO_USUARIO');

    // 7. Limite de 5 agendamentos futuros ativos no mesmo negócio
    const starts = [
      '2026-08-10T14:00:00.000Z',
      '2026-08-10T15:00:00.000Z',
      '2026-08-10T16:00:00.000Z',
      '2026-08-10T17:00:00.000Z',
      '2026-08-10T18:00:00.000Z',
    ];
    for (const s of starts) {
      const d = (
        await app.inject({
          method: 'POST',
          url: '/v1/public/studio-bela/appointments',
          headers: { ...consumerHeaders(consumerId, tenantId), 'idempotency-key': newId() },
          payload: { branch_id: branchId, item_kind: 'service', item_id: serviceId, professional_id: pro1, start: s },
        })
      ).json();
      const c = await app.inject({
        method: 'POST',
        url: `/v1/consumer/appointments/${d.appointment_id}/confirm`,
        headers: { ...consumerHeaders(consumerId), 'idempotency-key': newId() },
        payload: {},
      });
      expect(c.statusCode).toBe(200);
    }

    const sixth = await app.inject({
      method: 'POST',
      url: '/v1/public/studio-bela/appointments',
      headers: { ...consumerHeaders(consumerId, tenantId), 'idempotency-key': newId() },
      payload: { branch_id: branchId, item_kind: 'service', item_id: serviceId, professional_id: pro2, start: '2026-08-10T19:00:00.000Z' },
    });
    expect(sixth.statusCode).toBe(409);

    // 8. Expiração de hold (> 10 min) retorna 410 e varredura limpa RASCUNHO -> EXPIRADO
    const expDraft = (
      await app.inject({
        method: 'POST',
        url: '/v1/public/studio-bela/appointments',
        headers: { ...consumerHeaders(otherConsumer, tenantId), 'idempotency-key': newId() },
        payload: { branch_id: branchId, item_kind: 'service', item_id: serviceId, professional_id: pro2, start: '2026-08-10T19:00:00.000Z' },
      })
    ).json();
    currentNow = new Date('2026-08-10T10:15:00.000Z');
    const expConfirm = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${expDraft.appointment_id}/confirm`,
      headers: { ...consumerHeaders(otherConsumer), 'idempotency-key': newId() },
      payload: {},
    });
    expect(expConfirm.statusCode).toBe(410);
    const expiredSweep = await expireAppointmentDrafts(
      { tenant: env.spaces.tenant(tenantId), projections: env.spaces.projections, now: () => currentNow },
      tenantId,
    );
    expect(expiredSweep).toBe(0); // já expirado na tentativa de confirmação

    // 9. LGPD consumer.deactivated limpa índice global e cancela futuros
    const deact = consumerDeactivatedConsumer(() => env.spaces);
    await deact.handle(null, {
      event_id: newId(),
      event_type: 'identity.consumer.deactivated.v1',
      version: 1,
      occurred_at: currentNow.toISOString(),
      tenant_id: null,
      actor: { type: 'system', id: 'sys' },
      correlation_id: newId(),
      data: { consumer_id: consumerId },
    });
    const afterDeact = ListMyAppointmentsResponse.parse(
      (await app.inject({ method: 'GET', url: '/v1/consumer/appointments?scope=upcoming', headers: consumerHeaders(consumerId) })).json(),
    );
    expect(afterDeact.items).toHaveLength(0);

    await app.close();
  }, 60_000);
});

import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, binToUuid, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { GW_TOKEN, appointment, startEngagementEnv, type EngagementEnv } from '../../__tests__/engagement-env.ts';
import { applySchedulingEvent } from '../../events/scheduling.ts';
import { engagementPlugin } from '../../plugin.ts';
import { CareConsentService, expirePendingCareConsents } from './consent.ts';

let env: EngagementEnv;

beforeAll(async () => {
  env = await startEngagementEnv();
}, 180_000);

afterAll(async () => {
  await env?.stop();
});

const confirmedEvent = (a: ReturnType<typeof appointment>, at: Date) => {
  const ev = createEnvelope({
    event_type: 'scheduling.appointment.confirmed.v1',
    tenant_id: a.tenantId,
    actor: { type: 'user', id: newId() },
    correlation_id: newId(),
    data: {
      appointment_id: a.appointmentId,
      business_id: a.businessId,
      branch_id: a.branchId,
      consumer_id: a.consumerId,
      professional_id: a.professionalId,
      item_kind: 'service',
      item_id: newId(),
      from_state: 'RESERVADO',
      to_state: 'CONFIRMADO',
      start_at: a.startAt.toISOString(),
      end_at: new Date(a.startAt.getTime() + 3_600_000).toISOString(),
      timezone: 'America/Sao_Paulo',
      origin: 'link',
    },
  });
  return { ...ev, occurred_at: at.toISOString() };
};

// T011 — Fluxos e invariantes de consentimento da spec 020 + D73.
describe('consentimento para anotações (T011 + D73)', () => {
  it('cobre pedido por agendamento confirmado, evidência, bloqueio sem consentimento, link único, no_answer em 7 dias, OTP no balcão, revogação, histórico, broadens_use e documento ausente', async () => {
    const spaces = env.openSpaces();
    const tenantId = await env.provision();
    const healthBizId = newId();
    const beautyBizId = newId();
    const noDocBizId = newId();
    const consumerId = newId();
    const otherConsumerId = newId();
    let clock = new Date('2026-12-01T10:00:00Z');
    const otpSent: { consumerId: string; ip: string; code: string }[] = [];

    const ports = {
      consumer: async () => ({ name: 'Ana Silva', pre_registered: false }),
      businesses: async () => [
        { business_id: healthBizId, name: 'Clínica Vida', health_restrictions: true },
        { business_id: beautyBizId, name: 'Studio Beleza', health_restrictions: false },
        { business_id: noDocBizId, name: 'Espaço Sem Doc', health_restrictions: true },
      ],
      businessDocument: async (_t: string, b: string) => {
        if (b === healthBizId) {
          return { business_id: b, name: 'Clínica Vida', person_type: 'company' as const, document_formatted: 'CNPJ 11.222.333/0001-81', has_document: true };
        }
        if (b === beautyBizId) {
          return { business_id: b, name: 'Studio Beleza', person_type: 'individual' as const, document_formatted: 'CPF ***.456.789-**', has_document: true };
        }
        return { business_id: b, name: 'Espaço Sem Doc', person_type: null, document_formatted: null, has_document: false };
      },
      careOtpIssue: async (_t: string, i: { consumerId: string; ip: string }) => {
        otpSent.push({ ...i, code: '654321' });
        return { challenge_id: newId(), phone_masked: '+55 11 9****-4321', expires_at: new Date(clock.getTime() + 300_000).toISOString() };
      },
      careOtpVerify: async (_t: string, i: { code: string }) => ({ verified: i.code === '654321' }),
    };

    const app: FastifyInstance = Fastify();
    await app.register(engagementPlugin, {
      spaces,
      gatewayToken: GW_TOKEN,
      serviceToken: 'svc-secret',
      careNotesEnabled: () => true,
      now: () => clock,
      ports,
    });
    const svc = new CareConsentService({ spaces, enabled: async () => () => true, ports: () => ports, now: () => clock });

    try {
      // 1. Padrão por vertical + negócio sem documento (D73).
      const ownerHeaders = {
        [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
        [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), tenant_id: tenantId, auth_time: 0 }),
        [TENANT_HEADER]: tenantId,
        [ROLES_HEADER]: 'owner',
      };
      const healthSettings = await app.inject({ method: 'GET', url: `/v1/tenant/care/settings?business_id=${healthBizId}`, headers: ownerHeaders });
      expect(healthSettings.json()).toMatchObject({ business_id: healthBizId, notes_enabled: true, has_document: true, can_enable_notes: true });

      const beautySettings = await app.inject({ method: 'GET', url: `/v1/tenant/care/settings?business_id=${beautyBizId}`, headers: ownerHeaders });
      expect(beautySettings.json()).toMatchObject({ business_id: beautyBizId, notes_enabled: false, has_document: true, can_enable_notes: true });

      const noDocSettings = await app.inject({ method: 'GET', url: `/v1/tenant/care/settings?business_id=${noDocBizId}`, headers: ownerHeaders });
      expect(noDocSettings.json()).toMatchObject({
        business_id: noDocBizId,
        notes_enabled: false,
        has_document: false,
        can_enable_notes: false,
      });
      expect((noDocSettings.json() as { missing_document_reason: string | null }).missing_document_reason).toBeTruthy();

      const enableNoDoc = await app.inject({
        method: 'PUT',
        url: '/v1/tenant/care/settings',
        headers: ownerHeaders,
        payload: { business_id: noDocBizId, notes_enabled: true },
      });
      expect(enableNoDoc.statusCode).toBe(422);
      expect(enableNoDoc.json()).toMatchObject({ code: 'care.document_required' });

      // 2. Primeiro agendamento confirmado no negócio de saúde cria pedido único + link de uso único.
      const ap1 = appointment(tenantId, { businessId: healthBizId, consumerId });
      await applySchedulingEvent(spaces, confirmedEvent(ap1, clock), { careNotesEnabled: () => true, carePorts: () => ports });
      // Segundo agendamento confirmado enquanto já há pedido pendente não duplica pedido.
      const ap2 = appointment(tenantId, { businessId: healthBizId, consumerId });
      await applySchedulingEvent(spaces, confirmedEvent(ap2, clock), { careNotesEnabled: () => true, carePorts: () => ports });

      const tdb = spaces.tenant(tenantId);
      const pendingRows = await tdb
        .selectFrom('engagement_care_consent')
        .selectAll()
        .where('business_id', '=', uuidToBin(healthBizId))
        .where('holder_consumer_id', '=', uuidToBin(consumerId))
        .execute();
      expect(pendingRows).toHaveLength(1);
      expect(pendingRows[0]?.state).toBe('requested');

      // Enquanto pendente, guarda de escrita bloqueia com care.consent_required.
      await expect(svc.requireGranted(tenantId, healthBizId, consumerId)).rejects.toMatchObject({ code: 'care.consent_required' });

      // 3. Link de uso único mostra CNPJ e registra evidência ao aceitar; segundo uso dá 404.
      const issued = await svc.issueSingleUseLink(tenantId, binToUuid(pendingRows[0]!.consent_id));
      expect(issued).not.toBeNull();
      const opened = await app.inject({ method: 'GET', url: `/v1/a/care-consent/${issued!.token}` });
      expect(opened.statusCode).toBe(200);
      expect((opened.json() as { consent_text: string }).consent_text).toContain('Clínica Vida, CNPJ 11.222.333/0001-81');

      const accept = await app.inject({
        method: 'POST',
        url: `/v1/a/care-consent/${issued!.token}/decision`,
        headers: { 'user-agent': 'KoovelaBrowser/2.0 (Macintosh)', 'x-koovela-client-ip': '203.0.113.10' },
        payload: { decision: 'grant', text_version: '1' },
      });
      expect(accept.statusCode).toBe(200);
      expect(accept.json()).toMatchObject({ state: 'granted', text_version: '1', channel: 'notice_link' });

      // Reabrir o link já consumido retorna 404.
      expect((await app.inject({ method: 'GET', url: `/v1/a/care-consent/${issued!.token}` })).statusCode).toBe(404);

      const saved = await tdb
        .selectFrom('engagement_care_consent')
        .selectAll()
        .where('consent_id', '=', pendingRows[0]!.consent_id)
        .executeTakeFirstOrThrow();
      expect(saved.device_fingerprint).toBe('KoovelaBrowser/2.0 (Macintosh)');
      expect(saved.ip).toBe('203.0.113.10');
      expect(saved.granted_at).not.toBeNull();

      await expect(svc.requireGranted(tenantId, healthBizId, consumerId)).resolves.toMatchObject({ state: 'granted' });

      // 4. Pedido sem resposta vira no_answer após 7 dias corridos (D73) e vence o link.
      const apOther = appointment(tenantId, { businessId: healthBizId, consumerId: otherConsumerId });
      await applySchedulingEvent(spaces, confirmedEvent(apOther, clock), { careNotesEnabled: () => true, carePorts: () => ports });
      const otherReq = await tdb
        .selectFrom('engagement_care_consent')
        .selectAll()
        .where('holder_consumer_id', '=', uuidToBin(otherConsumerId))
        .executeTakeFirstOrThrow();
      const otherIssued = await svc.issueSingleUseLink(tenantId, binToUuid(otherReq.consent_id));
      expect(otherIssued).not.toBeNull();

      clock = new Date(clock.getTime() + 7 * 24 * 60 * 60_000 + 1000);
      const expiredCount = await expirePendingCareConsents(spaces, clock);
      expect(expiredCount).toBe(1);
      const afterExp = await tdb.selectFrom('engagement_care_consent').selectAll().where('consent_id', '=', otherReq.consent_id).executeTakeFirstOrThrow();
      expect(afterExp.state).toBe('no_answer');
      expect((await app.inject({ method: 'GET', url: `/v1/a/care-consent/${otherIssued!.token}` })).statusCode).toBe(404);
      await expect(svc.requireGranted(tenantId, healthBizId, otherConsumerId)).rejects.toMatchObject({ code: 'care.consent_required' });

      // 5. Equipe pede no balcão (OTP enviado ao celular do consumidor); código errado recusa; código certo aceita.
      await app.inject({ method: 'PUT', url: '/v1/tenant/care/settings', headers: ownerHeaders, payload: { business_id: beautyBizId, notes_enabled: true } });
      const beautyCounter = await app.inject({
        method: 'POST',
        url: '/v1/tenant/care/consent-requests',
        headers: { ...ownerHeaders, [ROLES_HEADER]: 'receptionist' },
        payload: { consumer_id: otherConsumerId, business_id: beautyBizId, channel: 'counter_otp' },
      });
      expect(beautyCounter.statusCode).toBe(202);
      expect(otpSent).toHaveLength(1);
      const counterReqId = (beautyCounter.json() as { request_id: string }).request_id;

      const wrongOtp = await app.inject({
        method: 'POST',
        url: `/v1/tenant/care/consent-requests/${counterReqId}/otp`,
        headers: { ...ownerHeaders, [ROLES_HEADER]: 'receptionist' },
        payload: { code: '000000' },
      });
      expect(wrongOtp.statusCode).toBe(400);
      await expect(svc.requireGranted(tenantId, beautyBizId, otherConsumerId)).rejects.toMatchObject({ code: 'care.consent_required' });

      const rightOtp = await app.inject({
        method: 'POST',
        url: `/v1/tenant/care/consent-requests/${counterReqId}/otp`,
        headers: { ...ownerHeaders, [ROLES_HEADER]: 'receptionist', 'user-agent': 'BalcaoPOS/1.0' },
        payload: { code: '654321' },
      });
      expect(rightOtp.statusCode).toBe(200);
      expect(rightOtp.json()).toMatchObject({ state: 'granted', channel: 'counter_otp' });

      // Consumidor vê CPF mascarado ***.456.789-** no texto do negócio PF (D73).
      const consumerHdrs = {
        [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
        [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: otherConsumerId, session_id: newId(), auth_time: 0 }),
      };
      const myList = await app.inject({ method: 'GET', url: '/v1/consumer/care-consents', headers: consumerHdrs });
      const beautyItem = (myList.json() as { items: { business_id: string; consent_text: string; document_formatted: string }[] }).items.find((x) => x.business_id === beautyBizId);
      expect(beautyItem?.document_formatted).toBe('CPF ***.456.789-**');
      expect(beautyItem?.consent_text).toContain('Studio Beleza, CPF ***.456.789-**');

      // 6. Revogação bloqueia novas anotações e publica evento; re-consentimento cria nova linha append-only preservando histórico.
      const revoked = await app.inject({
        method: 'PUT',
        url: `/v1/consumer/care-consents/${beautyBizId}`,
        headers: consumerHdrs,
        payload: { decision: 'revoke', text_version: '1', channel: 'web' },
      });
      expect(revoked.statusCode).toBe(200);
      expect(revoked.json()).toMatchObject({ state: 'revoked' });
      await expect(svc.requireGranted(tenantId, beautyBizId, otherConsumerId)).rejects.toMatchObject({ code: 'care.consent_required' });

      const schema = `t_${tenantId.replace(/-/g, '')}`;
      const revokedEvents = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM ${sql.id(schema)}.engagement_outbox WHERE event_type = 'engagement.care_consent.revoked.v1'`.execute(env.root);
      expect(Number(revokedEvents.rows[0]?.n)).toBe(1);

      const regrant = await app.inject({
        method: 'PUT',
        url: `/v1/consumer/care-consents/${beautyBizId}`,
        headers: consumerHdrs,
        payload: { decision: 'grant', text_version: '1', channel: 'app' },
      });
      expect(regrant.statusCode).toBe(200);
      const historyRows = await tdb
        .selectFrom('engagement_care_consent')
        .selectAll()
        .where('business_id', '=', uuidToBin(beautyBizId))
        .where('holder_consumer_id', '=', uuidToBin(otherConsumerId))
        .orderBy('created_at', 'asc')
        .execute();
      expect(historyRows.length).toBeGreaterThanOrEqual(2);
      expect(historyRows.some((r) => r.state === 'revoked')).toBe(true);
      expect(historyRows[historyRows.length - 1]?.state).toBe('granted');

      // 7. Nova versão do texto sem broadens_use mantém consentimento; com broadens_use = true exige novo consentimento.
      await spaces.global
        .insertInto('engagement_care_consent_text')
        .values({ version: '2', title: 'Texto v2', body: 'Texto atualizado sem ampliação para [Nome do negócio], [CNPJ / CPF mascarado].', broadens_use: false })
        .execute();
      await expect(svc.requireGranted(tenantId, beautyBizId, otherConsumerId)).resolves.toMatchObject({ state: 'granted' });

      await spaces.global
        .insertInto('engagement_care_consent_text')
        .values({ version: '3', title: 'Texto v3', body: 'Texto ampliado para [Nome do negócio], [CNPJ / CPF mascarado].', broadens_use: true })
        .execute();
      const myListV3 = await app.inject({ method: 'GET', url: '/v1/consumer/care-consents', headers: consumerHdrs });
      const beautyV3 = (myListV3.json() as { items: { business_id: string; requires_reconsent: boolean }[] }).items.find((x) => x.business_id === beautyBizId);
      expect(beautyV3?.requires_reconsent).toBe(true);
      await expect(svc.requireGranted(tenantId, beautyBizId, otherConsumerId)).rejects.toMatchObject({ code: 'care.consent_required' });
    } finally {
      await app.close();
    }
  }, 180_000);
});

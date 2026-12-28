import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { startEngagementEnv } from '../../__tests__/engagement-env.ts';
import { engagementPlugin } from '../../plugin.ts';
import { applyRecordsEvent } from './projection.ts';
import { PREFERENCES_WARNING } from '../record/record.ts';

const GW_TOKEN = 'gw-test-token-records-020';

function headers(tenantId: string, accountId: string, role: string, kind: 'staff' | 'support' = 'staff') {
  return {
    [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
    [ACTOR_HEADER]: encodeActor({ kind, subject_id: accountId, tenant_id: tenantId, session_id: newId(), auth_time: Math.floor(Date.now() / 1000) }),
    [TENANT_HEADER]: tenantId,
    [ROLES_HEADER]: role,
  };
}

describe('US5 projeção e ficha do consumidor (T030; REQ-ANO-041/042)', () => {
  it('alimenta projeção pelos eventos reais de 009, 012, 013, 016 e 020; mascara contato no suporte; sem pontos (015)', async () => {
    const env = await startEngagementEnv();
    const spaces = env.openSpaces();
    const now = new Date('2026-08-10T12:00:00.000Z');
    const tenantA = await env.provision();
    const tenantB = await env.provision();
    const bizA = newId();
    const bizB = newId();
    const branchA = newId();
    const consumerId = newId();

    const app = Fastify({ genReqId: () => newId() });
    await app.register(engagementPlugin, {
      spaces,
      gatewayToken: GW_TOKEN,
      serviceToken: 'svc-test-token',
      careNotesEnabled: () => true,
      now: () => now,
      ports: {
        consumer: async () => ({ name: 'Fernanda Alves', pre_registered: false }),
        businesses: async (tid) =>
          tid === tenantA ? [{ business_id: bizA, name: 'Studio A', health_restrictions: false }] : [{ business_id: bizB, name: 'Studio B', health_restrictions: false }],
      },
    });

    try {
      const evCompleted = createEnvelope({
        event_type: 'scheduling.appointment.completed.v1',
        tenant_id: tenantA,
        actor: { type: 'system', id: 'svc-scheduling' },
        correlation_id: newId(),
        data: { business_id: bizA, branch_id: branchA, consumer_id: consumerId },
      });
      const evNoShow = createEnvelope({
        event_type: 'scheduling.appointment.no_show.v1',
        tenant_id: tenantA,
        actor: { type: 'system', id: 'svc-scheduling' },
        correlation_id: newId(),
        data: { business_id: bizA, branch_id: branchA, consumer_id: consumerId },
      });
      const evPayment = createEnvelope({
        event_type: 'payments.payment.succeeded.v1',
        tenant_id: tenantA,
        actor: { type: 'system', id: 'svc-payments' },
        correlation_id: newId(),
        data: { business_id: bizA, branch_id: branchA, consumer_id: consumerId, amount_cents: 15000 },
      });
      const evSeries = createEnvelope({
        event_type: 'scheduling.series.created.v1',
        tenant_id: tenantA,
        actor: { type: 'system', id: 'svc-scheduling' },
        correlation_id: newId(),
        data: { business_id: bizA, branch_id: branchA, consumer_id: consumerId },
      });
      const evReview = createEnvelope({
        event_type: 'engagement.review.submitted.v1',
        tenant_id: tenantA,
        actor: { type: 'user', id: consumerId },
        correlation_id: newId(),
        data: { business_id: bizA, branch_id: branchA, consumer_id: consumerId },
      });
      const evAlert = createEnvelope({
        event_type: 'engagement.care_alert.changed.v1',
        tenant_id: tenantA,
        actor: { type: 'user', id: newId() },
        correlation_id: newId(),
        data: { business_id: bizA, consumer_id: consumerId, action: 'created' },
      });

      for (const ev of [evCompleted, evCompleted, evNoShow, evPayment, evSeries, evReview, evAlert]) {
        await applyRecordsEvent(spaces, ev);
      }

      // Atualiza telefone/nome base + preferências não sensíveis
      await spaces
        .tenant(tenantA)
        .insertInto('engagement_records_profile')
        .values({
          business_id: uuidToBin(bizA),
          consumer_id: uuidToBin(consumerId),
          display_name: 'Fernanda Alves',
          display_name_norm: 'fernanda alves',
          phone_masked: '11999991234',
          phone_hash: null,
          preferred_name: null,
          preferred_professional_id: null,
          operational_note: null,
          tags: null,
          updated_at: now,
        })
        .execute();

      const updRes = await app.inject({
        method: 'PUT',
        url: `/v1/tenant/consumers/${consumerId}/profile`,
        headers: headers(tenantA, newId(), 'receptionist'),
        payload: { business_id: bizA, preferred_name: 'Nanda', operational_note: 'Prefere água sem gás', tags: ['vip'] },
      });
      expect(updRes.statusCode).toBe(200);
      expect(updRes.json().preferences_warning).toBe(PREFERENCES_WARNING);

      // Proprietário vê gasto e todos os contadores (idempotente: visits_12m === 1 mesmo com evCompleted duplicado)
      const ownerRes = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/record?business_id=${bizA}`,
        headers: headers(tenantA, newId(), 'owner'),
      });
      expect(ownerRes.statusCode).toBe(200);
      expect(ownerRes.json().summary).toMatchObject({
        visits_12m: 1,
        no_shows_12m: 1,
        spend_12m_cents: '15000',
        active_series: 1,
        reviews_count: 1,
        has_active_alert: true,
      });

      // Recepção não vê gasto
      const recRes = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/record?business_id=${bizA}`,
        headers: headers(tenantA, newId(), 'receptionist'),
      });
      expect(recRes.statusCode).toBe(200);
      expect(recRes.json().summary.spend_12m_cents).toBeNull();

      // Suporte em sessão vê telefone mascarado
      const supRes = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/record?business_id=${bizA}`,
        headers: headers(tenantA, newId(), 'support', 'support'),
      });
      expect(supRes.statusCode).toBe(200);
      expect(supRes.json().phone_masked).toBe('****');

      // Outro negócio (tenantB) não vê dados de tenantA
      const otherRes = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/record?business_id=${bizB}`,
        headers: headers(tenantB, newId(), 'owner'),
      });
      expect(otherRes.statusCode).toBe(200);
      expect(otherRes.json().summary.visits_12m).toBe(0);
    } finally {
      await app.close();
      await env.stop();
    }
  }, 180_000);
});

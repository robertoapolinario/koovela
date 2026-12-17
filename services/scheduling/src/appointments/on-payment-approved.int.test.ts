import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, type Envelope } from '@koovela/platform-outbox';
import { TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { GW_TOKEN, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { testNoteCrypto } from '../crypto.ts';
import { schedulingPlugin } from '../plugin.ts';
import { paymentApprovedConsumer } from './on-payment-approved.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: false });
}, 300_000);

afterAll(async () => {
  await env?.stop();
});

async function seedAppointment(opts: {
  tenantId: string;
  state: 'PENDENTE_PAGAMENTO' | 'EXPIRADO' | 'CONFIRMADO';
  amountCents?: bigint;
}) {
  const appointmentId = newId();
  const businessId = newId();
  const branchId = newId();
  const consumerId = newId();
  const professionalId = newId();
  const itemId = newId();
  const occupancyId = newId();
  const now = new Date();
  const startAt = new Date(now.getTime() + 2 * 3_600_000);
  const endAt = new Date(startAt.getTime() + 30 * 60_000);
  const holdExpiresAt = new Date(now.getTime() + 10 * 60_000);

  const tenant = env.spaces.tenant(opts.tenantId);

  await tenant
    .insertInto('scheduling_occupancy')
    .values({
      occupancy_id: uuidToBin(occupancyId),
      parent_occupancy_id: null,
      business_id: uuidToBin(businessId),
      branch_id: uuidToBin(branchId),
      professional_id: uuidToBin(professionalId),
      person_id: null,
      resource_id: null,
      item_kind: 'service',
      item_id: uuidToBin(itemId),
      service_version_id: null,
      subject_id: null,
      duration_rule_version_id: null,
      protected_start: startAt,
      protected_end: endAt,
      shown_start: startAt,
      shown_end: endAt,
      kind: opts.state === 'CONFIRMADO' ? 'definitive' : 'hold',
      expires_at: opts.state === 'CONFIRMADO' ? null : holdExpiresAt,
      origin: 'consumer_web',
      appointment_id: uuidToBin(appointmentId),
      step_index: null,
      consumer_id: uuidToBin(consumerId),
      override_reason: null,
      created_by: uuidToBin(consumerId),
      granularity: 'cells',
      confirmed_at: opts.state === 'CONFIRMADO' ? now : null,
      released_at: opts.state === 'EXPIRADO' ? now : null,
      release_reason: opts.state === 'EXPIRADO' ? 'hold_abandoned' : null,
    })
    .execute();

  await tenant
    .insertInto('scheduling_appointment')
    .values({
      appointment_id: uuidToBin(appointmentId),
      business_id: uuidToBin(businessId),
      branch_id: uuidToBin(branchId),
      consumer_id: uuidToBin(consumerId),
      subject_id: null,
      professional_id: uuidToBin(professionalId),
      item_kind: 'service',
      item_id: uuidToBin(itemId),
      start_at: startAt,
      end_at: endAt,
      timezone: 'America/Sao_Paulo',
      state: opts.state,
      origin_ref: null,
      origin: 'direct',
      channel: 'consumer_web',
      consumer_chose_professional: true,
      note: null,
      occupancy_id: uuidToBin(occupancyId),
      rescheduled_from_id: null,
      price_snapshot_cents: opts.amountCents ?? 8500n,
      currency: 'BRL',
      gift_card_id: null,
      campaign_id: null,
      loyalty_redemption_id: null,
      final_amount_cents: opts.amountCents ?? 8500n,
      frozen: JSON.stringify({ policy_version_id: 'pol-v1', commission_rule_version_id: 'com-v1' }),
      checked_in_at: null,
      checked_out_at: null,
      created_by: uuidToBin(consumerId),
    })
    .execute();

  await env.spaces.projections
    .insertInto('scheduling_consumer_appointments_index')
    .values({
      consumer_id: uuidToBin(consumerId),
      tenant_id: uuidToBin(opts.tenantId),
      appointment_id: uuidToBin(appointmentId),
      item_kind: 'service',
      item_id: uuidToBin(itemId),
      business_name: 'Studio Teste',
      business_slug: 'studio-teste',
      branch_id: uuidToBin(branchId),
      branch_name: 'Unidade Centro',
      service_name: 'Corte',
      professional_id: uuidToBin(professionalId),
      professional_display_name: 'Ana',
      start_at: startAt,
      end_at: endAt,
      timezone: 'America/Sao_Paulo',
      state: opts.state,
      allowed_actions: JSON.stringify([]),
    })
    .execute();

  return { appointmentId, businessId, branchId, consumerId, professionalId, occupancyId };
}

function makeApprovedEnvelope(tenantId: string, appointmentId: string, eventId = newId()): Envelope {
  return {
    event_id: eventId,
    event_type: 'payments.payment.approved.v1',
    version: 1,
    tenant_id: tenantId,
    occurred_at: new Date().toISOString(),
    actor: { id: 'system:payments', type: 'system' },
    correlation_id: newId(),
    data: {
      payment_id: newId(),
      appointment_id: appointmentId,
      kind: 'full',
      method: 'pix',
      amount: { amount_cents: 8500, currency: 'BRL' },
    },
  };
}

describe('paymentApprovedConsumer + internal payment-context (REQ-PAG-022)', () => {
  it('promove PENDENTE_PAGAMENTO -> CONFIRMADO, é idempotente em replay e não altera EXPIRADO', async () => {
    const tenantId = await env.provision();
    const consumer = paymentApprovedConsumer(() => env.spaces);

    // 1. PENDENTE_PAGAMENTO -> CONFIRMADO
    const pending = await seedAppointment({ tenantId, state: 'PENDENTE_PAGAMENTO', amountCents: 9500n });
    const event1 = makeApprovedEnvelope(tenantId, pending.appointmentId);

    const r1 = await consumer.handle(null, event1);
    expect(r1).toBe('applied');

    const tenant = env.spaces.tenant(tenantId);
    const apptAfter = await tenant
      .selectFrom('scheduling_appointment')
      .select(['state'])
      .where('appointment_id', '=', uuidToBin(pending.appointmentId))
      .executeTakeFirstOrThrow();
    expect(apptAfter.state).toBe('CONFIRMADO');

    const occAfter = await tenant
      .selectFrom('scheduling_occupancy')
      .select(['kind', 'confirmed_at', 'expires_at'])
      .where('occupancy_id', '=', uuidToBin(pending.occupancyId))
      .executeTakeFirstOrThrow();
    expect(occAfter.kind).toBe('definitive');
    expect(occAfter.confirmed_at).not.toBeNull();
    expect(occAfter.expires_at).toBeNull();

    const projAfter = await env.spaces.projections
      .selectFrom('scheduling_consumer_appointments_index')
      .select(['state'])
      .where('appointment_id', '=', uuidToBin(pending.appointmentId))
      .executeTakeFirstOrThrow();
    expect(projAfter.state).toBe('CONFIRMADO');

    // 2. Idempotent replay (exact same event_id -> duplicate; new event_id -> already_confirmed)
    const rDup = await consumer.handle(null, event1);
    expect(rDup).toBe('duplicate');

    const rSecondEvent = await consumer.handle(null, makeApprovedEnvelope(tenantId, pending.appointmentId));
    expect(rSecondEvent).toBe('already_confirmed');

    const transitions = await tenant
      .selectFrom('scheduling_appointment_transition')
      .select(['from_state', 'to_state', 'reason'])
      .where('appointment_id', '=', uuidToBin(pending.appointmentId))
      .execute();
    expect(transitions).toHaveLength(1);
    expect(transitions[0]?.from_state).toBe('PENDENTE_PAGAMENTO');
    expect(transitions[0]?.to_state).toBe('CONFIRMADO');
    expect(transitions[0]?.reason).toBe('payment_approved');

    // 3. Safe no-op on EXPIRADO
    const expired = await seedAppointment({ tenantId, state: 'EXPIRADO', amountCents: 7000n });
    const rExpired = await consumer.handle(null, makeApprovedEnvelope(tenantId, expired.appointmentId));
    expect(rExpired).toBe('ignored_state');

    const expiredAfter = await tenant
      .selectFrom('scheduling_appointment')
      .select(['state'])
      .where('appointment_id', '=', uuidToBin(expired.appointmentId))
      .executeTakeFirstOrThrow();
    expect(expiredAfter.state).toBe('EXPIRADO');
  });

  it('GET /v1/internal/scheduling/appointments/:appointment_id/payment-context retorna contexto e isola tenants (404)', async () => {
    const tenantA = await env.provision();
    const tenantB = await env.provision();
    const seeded = await seedAppointment({ tenantId: tenantA, state: 'PENDENTE_PAGAMENTO', amountCents: 12000n });

    const app = Fastify();
    await app.register(schedulingPlugin, {
      spaces: env.spaces,
      ports: env.ports,
      crypto: testNoteCrypto(),
      gatewayToken: GW_TOKEN,
      serviceToken: SVC_TOKEN,
    });
    await app.ready();

    const rOk = await app.inject({
      method: 'GET',
      url: `/v1/internal/scheduling/appointments/${seeded.appointmentId}/payment-context`,
      headers: {
        authorization: `Bearer ${SVC_TOKEN}`,
        [TENANT_HEADER]: tenantA,
      },
    });
    expect(rOk.statusCode, rOk.body).toBe(200);
    const body = rOk.json();
    expect(body.appointment_id).toBe(seeded.appointmentId);
    expect(body.business_id).toBe(seeded.businessId);
    expect(body.consumer_id).toBe(seeded.consumerId);
    expect(body.professional_id).toBe(seeded.professionalId);
    expect(body.state).toBe('PENDENTE_PAGAMENTO');
    expect(body.amount_cents).toBe(12000);
    expect(body.currency).toBe('BRL');
    expect(body.hold_expires_at).toBeTruthy();
    expect(body.frozen).toEqual({ policy_version_id: 'pol-v1', commission_rule_version_id: 'com-v1' });

    // Cross-tenant A -> B returns 404
    const rCross = await app.inject({
      method: 'GET',
      url: `/v1/internal/scheduling/appointments/${seeded.appointmentId}/payment-context`,
      headers: {
        authorization: `Bearer ${SVC_TOKEN}`,
        [TENANT_HEADER]: tenantB,
      },
    });
    expect(rCross.statusCode).toBe(404);

    await app.close();
  });
});

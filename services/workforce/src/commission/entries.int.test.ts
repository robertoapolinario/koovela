import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startWorkforceEnv, type WorkforceEnv } from '../__tests__/workforce-env.ts';
import { getProfessionalCommissions, setCommissionSettings, upsertCommissionRule } from './commission.ts';
import { domainModule } from '../index.ts';
import { commissionPaymentsConsumer, commissionSchedulingConsumer } from './entries.ts';
import type { Caller } from '../context.ts';

let env: WorkforceEnv;

beforeAll(async () => {
  env = await startWorkforceEnv();
});
afterAll(async () => env?.stop());

async function setupProWithRule(tenantId: string, rateBps = 4_000) {
  const { businessId, branchIds } = await env.seedBusiness(tenantId, {
    branches: [{ name: 'Matriz SP', timezone: 'America/Sao_Paulo' }],
  });
  const branchId = branchIds[0]!;
  const serviceId = newId();
  const professionalId = newId();
  const personId = newId();
  const tdb = env.spaces.tenant(tenantId);

  await tdb
    .insertInto('workforce_professional')
    .values({
      professional_id: uuidToBin(professionalId),
      business_id: uuidToBin(businessId),
      person_id: uuidToBin(personId),
      display_name: 'Ana Costa',
      bio: null,
      specialties: JSON.stringify([]),
      photo_media_id: null,
      photo_url: null,
      image_consent_at: null,
      council: null,
      registration_number: null,
      registration_uf: null,
      state: 'active',
      recipient_state: 'active',
    })
    .execute();

  await tdb
    .insertInto('workforce_professional_branch')
    .values({
      professional_id: uuidToBin(professionalId),
      branch_id: uuidToBin(branchId),
    })
    .execute();

  const caller: Caller = {
    accountId: newId(),
    personId: null,
    tenantId,
    roles: ['owner'],
    branchScope: null,
    ip: '127.0.0.1',
    requestId: newId(),
    correlationId: newId(),
  };

  await setCommissionSettings(
    { tenant: tdb, ports: env.ports },
    caller,
    { business_id: businessId, base: 'discounted', deduct_payment_fees: false, valid_from: '2026-12-01T00:00:00.000Z' },
  );

  await upsertCommissionRule(
    { tenant: tdb, ports: env.ports },
    caller,
    { business_id: businessId, level: 'business', rate_bps: rateBps, valid_from: '2026-12-01T00:00:00.000Z' },
  );

  return { businessId, branchId, serviceId, professionalId, caller };
}

describe('workforce — projeção de extrato de comissão (007 T048, D68)', () => {
  it('registra consumidores de scheduling e payments fora dos testes em domainModule.consumers', () => {
    const queues = (domainModule.consumers ?? []).map((c) => c.topology.queue);
    expect(queues).toContain('workforce.commission.scheduling');
    expect(queues).toContain('workforce.commission.payments');

    const sched = (domainModule.consumers ?? []).find((c) => c.topology.queue === 'workforce.commission.scheduling');
    expect(sched?.topology.exchange).toBe('scheduling.events');
    expect(sched?.topology.bindings).toContain('scheduling.appointment.completed.v1');

    const pay = (domainModule.consumers ?? []).find((c) => c.topology.queue === 'workforce.commission.payments');
    expect(pay?.topology.exchange).toBe('payments.events');
    expect(pay?.topology.bindings).toEqual(
      expect.arrayContaining([
        'payments.payment.approved.v1',
        'payments.payment.on_site_recorded.v1',
        'payments.payment.voided.v1',
        'payments.refund.succeeded.v1',
        'payments.chargeback.opened.v1',
        'payments.chargeback.won.v1',
        'payments.chargeback.lost.v1',
      ]),
    );
  });

  it('projeta atendimento concluído, confirma proporcional (sinal + no local), é idempotente e reverte apenas em estorno/chargeback perdido (D68)', async () => {
    const tenantId = await env.provision();
    const { businessId, branchId, serviceId, professionalId, caller } = await setupProWithRule(tenantId, 4_000);
    const tdb = env.spaces.tenant(tenantId);
    const schedConsumer = commissionSchedulingConsumer(() => env.spaces);
    const payConsumer = commissionPaymentsConsumer(() => env.spaces);

    const appointmentId = newId();
    const occurredAt = new Date('2026-12-20T15:00:00.000Z');

    // 1. Atendimento concluído (009) — R$ 100,00 com comissão de 40% = R$ 40,00 estimada
    const completedEnv = createEnvelope({
      event_type: 'scheduling.appointment.completed.v1',
      tenant_id: tenantId,
      occurred_at: occurredAt,
      actor: { id: 'staff-1', type: 'user' },
      correlation_id: newId(),
      data: {
        appointment_id: appointmentId,
        business_id: businessId,
        branch_id: branchId,
        professional_id: professionalId,
        consumer_id: newId(),
        item_kind: 'service',
        item_id: serviceId,
        from_state: 'IN_SERVICE',
        to_state: 'COMPLETED',
        start_at: occurredAt.toISOString(),
        price_snapshot: { amount_cents: 10_000, currency: 'BRL' },
      },
    });

    expect(await schedConsumer.handle(null, completedEnv)).toBe('projected');
    // Reentrega do mesmo evento não duplica
    expect(await schedConsumer.handle(null, completedEnv)).toBe('duplicate');

    let ledger = await getProfessionalCommissions({ tenant: tdb, ports: env.ports }, caller, professionalId, {
      period: 'month',
      date: '2026-12-20',
    });
    expect(ledger.total_estimated.amount_cents).toBe(4_000);
    expect(ledger.total_confirmed.amount_cents).toBe(0);
    expect(ledger.entries).toHaveLength(1);

    // 2. Sinal online de R$ 30,00 (012) -> confirma 40% = R$ 12,00 (D68: proporcional)
    const depositEnv = createEnvelope({
      event_type: 'payments.payment.approved.v1',
      tenant_id: tenantId,
      occurred_at: new Date('2026-12-20T15:05:00.000Z'),
      actor: { id: 'psp-webhook', type: 'system' },
      correlation_id: newId(),
      data: {
        payment_id: newId(),
        appointment_id: appointmentId,
        amount_cents: 3_000,
        currency: 'BRL',
        method: 'pix',
      },
    });
    expect(await payConsumer.handle(null, depositEnv)).toBe('projected');
    expect(await payConsumer.handle(null, depositEnv)).toBe('duplicate');

    // 3. Restante no local de R$ 70,00 (012) -> confirma 40% = R$ 28,00 (total confirmado = R$ 40,00)
    const onSiteEnv = createEnvelope({
      event_type: 'payments.payment.on_site_recorded.v1',
      tenant_id: tenantId,
      occurred_at: new Date('2026-12-20T16:00:00.000Z'),
      actor: { id: 'staff-1', type: 'user' },
      correlation_id: newId(),
      data: {
        payment_id: newId(),
        appointment_id: appointmentId,
        amount_cents: 7_000,
        currency: 'BRL',
        method: 'cash',
      },
    });
    expect(await payConsumer.handle(null, onSiteEnv)).toBe('projected');

    ledger = await getProfessionalCommissions({ tenant: tdb, ports: env.ports }, caller, professionalId, {
      period: 'month',
      date: '2026-12-20',
    });
    expect(ledger.total_confirmed.amount_cents).toBe(4_000);
    expect(ledger.entries).toHaveLength(3);

    // 4. Chargeback aberto NÃO desconta comissão (D68)
    const cbOpenEnv = createEnvelope({
      event_type: 'payments.chargeback.opened.v1',
      tenant_id: tenantId,
      occurred_at: new Date('2026-12-21T10:00:00.000Z'),
      actor: { id: 'psp-webhook', type: 'system' },
      correlation_id: newId(),
      data: { chargeback_id: newId(), payment_id: newId(), appointment_id: appointmentId, amount_cents: 3_000, state: 'opened' },
    });
    expect(await payConsumer.handle(null, cbOpenEnv)).toBe('ignored');

    // 5. Estorno parcial de R$ 50,00 -> reversal de -R$ 20,00 sem editar linhas originais
    const refundEnv = createEnvelope({
      event_type: 'payments.refund.succeeded.v1',
      tenant_id: tenantId,
      occurred_at: new Date('2026-12-21T12:00:00.000Z'),
      actor: { id: 'owner-1', type: 'user' },
      correlation_id: newId(),
      data: {
        refund_id: newId(),
        payment_id: newId(),
        appointment_id: appointmentId,
        amount_cents: 5_000,
        currency: 'BRL',
        origin: 'manual',
        reason: 'partial_refund',
      },
    });
    expect(await payConsumer.handle(null, refundEnv)).toBe('reversed');
    expect(await payConsumer.handle(null, refundEnv)).toBe('duplicate');

    ledger = await getProfessionalCommissions({ tenant: tdb, ports: env.ports }, caller, professionalId, {
      period: 'month',
      date: '2026-12-20',
    });
    expect(ledger.total_confirmed.amount_cents).toBe(2_000);
    expect(ledger.entries.filter((e) => e.kind === 'reversal')).toHaveLength(1);
    expect(ledger.entries.filter((e) => e.kind === 'earning')).toHaveLength(3);

    // 6. Chargeback perdido de R$ 20,00 -> reversal de -R$ 8,00 (total confirmado = R$ 12,00)
    const cbLostEnv = createEnvelope({
      event_type: 'payments.chargeback.lost.v1',
      tenant_id: tenantId,
      occurred_at: new Date('2026-12-22T12:00:00.000Z'),
      actor: { id: 'psp-webhook', type: 'system' },
      correlation_id: newId(),
      data: { chargeback_id: newId(), payment_id: newId(), appointment_id: appointmentId, amount_cents: 2_000, state: 'lost' },
    });
    expect(await payConsumer.handle(null, cbLostEnv)).toBe('reversed');

    ledger = await getProfessionalCommissions({ tenant: tdb, ports: env.ports }, caller, professionalId, {
      period: 'month',
      date: '2026-12-20',
    });
    expect(ledger.total_confirmed.amount_cents).toBe(1_200);
    expect(ledger.entries.filter((e) => e.kind === 'reversal')).toHaveLength(2);
  });
});

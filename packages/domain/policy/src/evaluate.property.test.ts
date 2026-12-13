import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluatePolicy, type PolicyAppointmentInput, type PolicyConsumerHistoryInput, type PolicyVersionInput } from './evaluate.ts';

const basePolicyArb: fc.Arbitrary<PolicyVersionInput> = fc.record({
  policy_version_id: fc.uuid(),
  free_cancel_hours: fc.integer({ min: 0, max: 168 }),
  free_reschedule_hours: fc.integer({ min: 0, max: 168 }),
  reschedule_limit: fc.option(fc.integer({ min: 0, max: 5 }), { nil: null }),
  late_cancel_fee_pct: fc.integer({ min: 0, max: 100 }),
  no_show_fee_pct: fc.integer({ min: 0, max: 100 }),
  grace_minutes: fc.integer({ min: 5, max: 60 }),
  block_app_cancel_outside_window: fc.boolean(),
  fee_form: fc.constantFrom('retain_deposit', 'retain_deposit_and_charge_card', 'record_only'),
  deposit_kind: fc.constantFrom('percent', 'fixed'),
  deposit_value: fc.integer({ min: 10, max: 100 }),
  deposit_payment_minutes: fc.integer({ min: 5, max: 30 }),
  require_deposit_after_no_shows: fc.option(fc.integer({ min: 1, max: 5 }), { nil: null }),
  exceptions: fc.constant([]),
  service_deposit_modes: fc.constant([]),
});

describe('evaluatePolicy — propriedades (portão G-VIII)', () => {
  it('retido + devolvido = sinal pago; multa <= preço congelado; nunca negativo', () => {
    fc.assert(
      fc.property(
        basePolicyArb,
        fc.bigInt({ min: 0n, max: 500_000n }), // price_cents
        fc.bigInt({ min: 0n, max: 500_000n }), // deposit_paid_cents
        fc.constantFrom('cancel', 'reschedule', 'no_show'),
        fc.integer({ min: -200, max: 200 }), // hoursBeforeStart
        (policy, priceCents, depositPaidCents, action, hoursBeforeStart) => {
          const startAt = new Date('2026-12-20T14:00:00Z');
          const now = new Date(startAt.getTime() - hoursBeforeStart * 3600_000);
          const appt: PolicyAppointmentInput = {
            appointment_id: '01900000-0000-7000-8000-000000000001',
            service_id: '01900000-0000-7000-8000-000000000002',
            consumer_id: '01900000-0000-7000-8000-000000000003',
            start_at: startAt,
            price_cents: priceCents,
            deposit_paid_cents: depositPaidCents,
            reschedule_count: 0,
            is_package: false,
            is_health: false,
            health_deposit_cents: null,
            cancelled_by: action === 'cancel' ? 'consumer' : undefined,
          };
          const history: PolicyConsumerHistoryInput = {
            no_show_count_12m: 0,
            has_recent_no_show_90d: false,
            is_new_consumer: false,
          };
          const res = evaluatePolicy(policy, appt, now, history, action);
          expect(res.consequence.retained_cents + res.consequence.refunded_cents).toBe(depositPaidCents);
          expect(res.consequence.fee_cents).toBeGreaterThanOrEqual(0n);
          expect(res.consequence.retained_cents).toBeGreaterThanOrEqual(0n);
          expect(res.consequence.refunded_cents).toBeGreaterThanOrEqual(0n);
          expect(res.consequence.fee_cents).toBeLessThanOrEqual(priceCents);
        },
      ),
    );
  });

  it('cancelamento pelo estabelecimento nunca gera multa e devolve todo o sinal', () => {
    fc.assert(
      fc.property(basePolicyArb, fc.bigInt({ min: 0n, max: 100_000n }), fc.bigInt({ min: 0n, max: 100_000n }), (policy, price, deposit) => {
        const startAt = new Date('2026-12-20T14:00:00Z');
        const now = new Date('2026-12-20T13:50:00Z');
        const res = evaluatePolicy(
          policy,
          {
            appointment_id: '01900000-0000-7000-8000-000000000001',
            service_id: '01900000-0000-7000-8000-000000000002',
            consumer_id: '01900000-0000-7000-8000-000000000003',
            start_at: startAt,
            price_cents: price,
            deposit_paid_cents: deposit,
            reschedule_count: 0,
            is_package: false,
            is_health: false,
            health_deposit_cents: null,
            cancelled_by: 'business',
          },
          now,
          { no_show_count_12m: 0, has_recent_no_show_90d: false, is_new_consumer: false },
          'cancel',
        );
        expect(res.consequence.kind).toBe('free');
        expect(res.consequence.fee_cents).toBe(0n);
        expect(res.consequence.retained_cents).toBe(0n);
        expect(res.consequence.refunded_cents).toBe(deposit);
      }),
    );
  });

  it('pacote: no_show consome sessão sem cobrança em dinheiro', () => {
    fc.assert(
      fc.property(basePolicyArb, fc.bigInt({ min: 1000n, max: 100_000n }), (policy, price) => {
        const startAt = new Date('2026-12-20T14:00:00Z');
        const res = evaluatePolicy(
          policy,
          {
            appointment_id: '01900000-0000-7000-8000-000000000001',
            service_id: '01900000-0000-7000-8000-000000000002',
            consumer_id: '01900000-0000-7000-8000-000000000003',
            start_at: startAt,
            price_cents: price,
            deposit_paid_cents: 0n,
            reschedule_count: 0,
            is_package: true,
            is_health: false,
            health_deposit_cents: null,
          },
          new Date('2026-12-20T14:30:00Z'),
          { no_show_count_12m: 0, has_recent_no_show_90d: false, is_new_consumer: false },
          'no_show',
        );
        expect(res.consequence.kind).toBe('session_consumed');
        expect(res.consequence.fee_cents).toBe(0n);
      }),
    );
  });

  it('saúde (D48): só retém o sinal da D48 fora da janela, sem multa percentual', () => {
    fc.assert(
      fc.property(basePolicyArb, fc.bigInt({ min: 0n, max: 50_000n }), (policy, healthDeposit) => {
        const startAt = new Date('2026-12-20T14:00:00Z');
        const lateNow = new Date(startAt.getTime() + 30 * 60_000);
        const res = evaluatePolicy(
          policy,
          {
            appointment_id: '01900000-0000-7000-8000-000000000001',
            service_id: '01900000-0000-7000-8000-000000000002',
            consumer_id: '01900000-0000-7000-8000-000000000003',
            start_at: startAt,
            price_cents: 0n,
            deposit_paid_cents: healthDeposit,
            reschedule_count: 0,
            is_package: false,
            is_health: true,
            health_deposit_cents: healthDeposit > 0n ? healthDeposit : null,
          },
          lateNow,
          { no_show_count_12m: 0, has_recent_no_show_90d: false, is_new_consumer: false },
          'no_show',
        );
        if (healthDeposit > 0n) {
          expect(res.consequence.kind).toBe('health_deposit_retained');
          expect(res.consequence.retained_cents).toBe(healthDeposit);
          expect(res.consequence.refunded_cents).toBe(0n);
        } else {
          expect(res.consequence.kind).toBe('free');
          expect(res.consequence.fee_cents).toBe(0n);
        }
      }),
    );
  });
});

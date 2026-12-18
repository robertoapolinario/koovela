import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { AppError } from '@koovela/platform-errors';
import { money } from '@koovela/platform-money';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as upTenant0001 } from '../../migrations/0001_tenant.ts';
import { up as upTenant0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as upTenant0005 } from '../../migrations/0006_checkout_tenant.ts';
import { up as upTenant0007 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as upTenant0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { up as upTenant0017 } from '../../migrations/0017_payee_owner_id.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { payAppointment } from './checkout.ts';
import { handlePaymentApproved } from './on-approved.ts';
import {
  hasUnknownPaymentForAppointment,
  PspCircuitBreaker,
  reconcileUnknownPayments,
  type UnknownPaymentAlert,
} from './unknown-state.ts';

const TENANT_ID = '01900000-0000-7000-8000-000000000011';
const BIZ_ID = 'biz_unk001_0000001_0000001';
const CONSUMER_ID = 'con_unk001_0000001_0000001';

const actor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'owner' as const,
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tenantDb: Kysely<any>;

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  });
  await sql`CREATE DATABASE IF NOT EXISTS test_unknown_state`.execute(root);
  await root.destroy();

  tenantDb = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'test_unknown_state',
  } as never) as never;
  await sql`USE test_unknown_state`.execute(tenantDb);
  await upTenant0001(tenantDb);
  await upTenant0004(tenantDb);
  await upTenant0005(tenantDb);
  await upTenant0007(tenantDb);
  await upTenant0014(tenantDb);
  await upTenant0017(tenantDb);

  const seedProvider = new FakePaymentProvider();
  const payee = await registerPayee(tenantDb, seedProvider, {
    tenantId: TENANT_ID,
    level: 'business',
    ownerRef: BIZ_ID,
    holderKind: 'pj',
    holderName: 'Salão Resiliência LTDA',
    holderDocument: '12345678000199',
    bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
    actor,
  });
  await applyPayeeWebhookState(tenantDb, {
    tenantId: TENANT_ID,
    pspRecipientRef: payee.psp_recipient_ref,
    state: 'active',
    correlationId: randomUUID(),
  });
}, 120_000);

afterAll(async () => {
  await tenantDb?.destroy();
  await mysql?.stop();
});

describe('US2 — Estado desconhecido, reconciliação e circuit breaker PSP (T066)', () => {
  it('timeout do PSP persiste state=unknown, bloqueia cobrança duplicada e reconcilia sem cobrar duas vezes', async () => {
    const provider = new FakePaymentProvider();
    provider.setNextPaymentBehavior('timeout');
    const appointmentId = 'apt_tmo001_0000001_0000001';
    const t0 = new Date('2026-12-16T15:00:00.000Z');

    const res = await payAppointment(
      { tenantDb, provider },
      {
        tenantId: TENANT_ID,
        appointmentId,
        businessId: BIZ_ID,
        consumerId: CONSUMER_ID,
        idempotencyKey: 'idem-timeout-1',
        amountCents: 10_000n,
        method: 'card',
        cardToken: 'tok_ok',
        correlationId: randomUUID(),
        now: t0,
      },
    );

    expect(res.state).toBe('unknown');
    expect(await hasUnknownPaymentForAppointment(tenantDb, appointmentId)).toBe(true);

    // Second attempt for the same appointment MUST be blocked while unknown exists.
    await expect(
      payAppointment(
        { tenantDb, provider },
        {
          tenantId: TENANT_ID,
          appointmentId,
          businessId: BIZ_ID,
          consumerId: CONSUMER_ID,
          idempotencyKey: 'idem-timeout-2',
          amountCents: 10_000n,
          method: 'card',
          cardToken: 'tok_ok',
          correlationId: randomUUID(),
          now: t0,
        },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AppError &&
        err.status === 409 &&
        err.code === 'payments.unknown_state_pending',
    );

    // Simulate PSP having created ref & approved it; worker polls and reconciles.
    const pspRef = 'fake_pay_reconciled_1';
    await tenantDb
      .updateTable('payments_payment')
      .set({ psp_payment_ref: pspRef })
      .where('id', '=', res.payment_id)
      .execute();
    provider.setPaymentStatus(pspRef, 'approved', money(250n));

    const summary = await reconcileUnknownPayments(
      {
        tenantDb,
        provider,
        tenantId: TENANT_ID,
        onApproved: (input) => handlePaymentApproved({ tenantDb, provider }, input),
      },
      { now: new Date(t0.getTime() + 60_000) },
    );

    expect(summary.resolved).toBe(1);
    expect(summary.alerted).toBe(0);
    expect(await hasUnknownPaymentForAppointment(tenantDb, appointmentId)).toBe(false);

    const row = await tenantDb
      .selectFrom('payments_payment')
      .select(['state', 'psp_fee_cents'])
      .where('id', '=', res.payment_id)
      .executeTakeFirstOrThrow();
    expect(row.state).toBe('approved');
    expect(BigInt(row.psp_fee_cents)).toBe(250n);
  });

  it('emite alerta operacional quando pagamento permanece em unknown por mais de 15 minutos', async () => {
    const provider = new FakePaymentProvider();
    provider.setNextPaymentBehavior('timeout');
    const t0 = new Date('2026-12-16T16:00:00.000Z');

    const res = await payAppointment(
      { tenantDb, provider },
      {
        tenantId: TENANT_ID,
        appointmentId: 'apt_alr001_0000001_0000001',
        businessId: BIZ_ID,
        consumerId: CONSUMER_ID,
        idempotencyKey: 'idem-alert-1',
        amountCents: 9_000n,
        method: 'pix',
        correlationId: randomUUID(),
        now: t0,
      },
    );

    const alerts: UnknownPaymentAlert[] = [];
    const summary = await reconcileUnknownPayments(
      {
        tenantDb,
        provider,
        tenantId: TENANT_ID,
        onAlert: (alert) => {
          alerts.push(alert);
        },
      },
      { now: new Date(t0.getTime() + 16 * 60_000) },
    );

    expect(summary.resolved).toBe(0);
    expect(summary.alerted).toBe(1);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.paymentId).toBe(res.payment_id);
    expect(alerts[0]!.elapsedMs).toBeGreaterThan(15 * 60_000);
  });

  it('indisponibilidade do PSP abre o circuit breaker e devolve 503 payments.psp_unavailable com on_site_fallback_allowed', async () => {
    const provider = new FakePaymentProvider();
    const breaker = new PspCircuitBreaker({ failureThreshold: 2, cooldownMs: 60_000 });
    const now = new Date('2026-12-16T17:00:00.000Z');

    // Two consecutive PSP outages trip the breaker.
    for (let i = 1; i <= 2; i += 1) {
      provider.setNextPaymentBehavior('unavailable');
      await expect(
        payAppointment(
          { tenantDb, provider, circuitBreaker: breaker },
          {
            tenantId: TENANT_ID,
            appointmentId: `apt_brk00${i}_0000001_0000001`,
            businessId: BIZ_ID,
            consumerId: CONSUMER_ID,
            idempotencyKey: `idem-breaker-${i}`,
            amountCents: 6_000n,
            method: 'pix',
            onSiteFallbackAllowed: true,
            correlationId: randomUUID(),
            now,
          },
        ),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof AppError &&
          err.status === 503 &&
          err.code === 'payments.psp_unavailable' &&
          err.vars.on_site_fallback_allowed === true,
      );
    }

    expect(breaker.isOpen(now)).toBe(true);

    // Next call fails fast from circuit breaker without even calling PSP.
    await expect(
      payAppointment(
        { tenantDb, provider, circuitBreaker: breaker },
        {
          tenantId: TENANT_ID,
          appointmentId: 'apt_brk003_0000001_0000001',
          businessId: BIZ_ID,
          consumerId: CONSUMER_ID,
          idempotencyKey: 'idem-breaker-3',
          amountCents: 6_000n,
          method: 'pix',
          onSiteFallbackAllowed: true,
          correlationId: randomUUID(),
          now,
        },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AppError &&
        err.status === 503 &&
        err.code === 'payments.psp_unavailable' &&
        err.vars.on_site_fallback_allowed === true,
    );
  });

  it('kill switch payments.checkout_kill ativo devolve 503 payments.psp_unavailable', async () => {
    const provider = new FakePaymentProvider();
    await expect(
      payAppointment(
        { tenantDb, provider, isCheckoutKillActive: () => true },
        {
          tenantId: TENANT_ID,
          appointmentId: 'apt_kil001_0000001_0000001',
          businessId: BIZ_ID,
          consumerId: CONSUMER_ID,
          idempotencyKey: 'idem-kill-1',
          amountCents: 5_000n,
          method: 'pix',
          onSiteFallbackAllowed: false,
          correlationId: randomUUID(),
        },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AppError &&
        err.status === 503 &&
        err.code === 'payments.psp_unavailable' &&
        err.vars.on_site_fallback_allowed === false,
    );
  });
});

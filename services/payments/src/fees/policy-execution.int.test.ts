import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { up as upTenant0001 } from '../../migrations/0001_tenant.ts';
import { up as upPlatform0002 } from '../../migrations/0002_saved_card.ts';
import { up as upTenant0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as upTenant0005 } from '../../migrations/0005_relax_split_part_checks.ts';
import { up as upTenant0006 } from '../../migrations/0006_checkout_tenant.ts';
import { up as upPlatform0007 } from '../../migrations/0007_saved_cards_and_attempts.ts';
import { up as upPlatform0013 } from '../../migrations/0013_saved_card_consumer_ref.ts';
import { up as upTenant0008 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as upTenant0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { up as upTenant0017 } from '../../migrations/0017_payee_owner_id.ts';
import { money } from '@koovela/platform-money';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { executePolicyRefund, refundAppointmentDepositOnCancel } from '../refunds/policy-refund.ts';
import { buildAndPersistSplit } from '../split/build.ts';
import { handlePolicyFeeChanged } from './execute.ts';

const TENANT_ID = '01900000-0000-7000-8000-000000000051';
const BIZ_ID = 'biz_pol001_0000001_0000001';
const FEE_CFG_ID = 'fcv_pol001_0000001_0000001';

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
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;
let businessPayeeId: string;

function makeId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

async function seedDepositWithSplit(opts: {
  readonly appointmentId: string;
  readonly consumerId: string;
  readonly grossCents: bigint;
  readonly pspFeeCents: bigint;
  readonly takeRateBps?: number;
  readonly bookingFeeCents?: bigint;
}): Promise<{ paymentId: string; splitId: string; originalParts: Array<{ id: string; amount_cents: string }> }> {
  const paymentId = makeId('pay');
  const pspPaymentRef = `psp_${paymentId}`;

  await tenantDb
    .insertInto('payments_payment')
    .values({
      id: paymentId,
      appointment_id: opts.appointmentId,
      consumer_id: opts.consumerId,
      kind: 'deposit',
      method: 'pix',
      state: 'approved',
      amount_cents: opts.grossCents.toString(),
      psp_fee_cents: opts.pspFeeCents.toString(),
      idempotency_key: `seed_${paymentId}`,
      psp_payment_ref: pspPaymentRef,
      last_psp_event_at: new Date(),
    })
    .execute();

  const splitRes = await tenantDb.transaction().execute((trx) =>
    buildAndPersistSplit(trx, {
      paymentId,
      grossCents: opts.grossCents,
      pspFeeCents: opts.pspFeeCents,
      feeConfigVersionId: FEE_CFG_ID,
      takeRateBps: opts.takeRateBps ?? 1000,
      bookingFeeCents: opts.bookingFeeCents ?? 0n,
      businessPayeeId,
    }),
  );

  const partRows = await tenantDb
    .selectFrom('payments_split_part')
    .select(['id', 'amount_cents'])
    .where('split_id', '=', splitRes.splitId!)
    .execute();

  return {
    paymentId,
    splitId: splitRes.splitId!,
    originalParts: partRows.map((r) => ({ id: String(r.id), amount_cents: String(r.amount_cents) })),
  };
}

async function assertLedgerBalanced(): Promise<void> {
  const rows = await tenantDb
    .selectFrom('payments_posting')
    .select(['journal_id', 'amount_cents'])
    .execute();

  let grandTotal = 0n;
  const byJournal = new Map<string, bigint>();
  for (const r of rows) {
    const cents = BigInt(r.amount_cents);
    grandTotal += cents;
    const jId = String(r.journal_id);
    byJournal.set(jId, (byJournal.get(jId) ?? 0n) + cents);
  }

  expect(grandTotal).toBe(0n);
  for (const [, sum] of byJournal) {
    expect(sum).toBe(0n);
  }
}

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  });
  await sql`CREATE DATABASE IF NOT EXISTS test_policy_tenant`.execute(root);
  await sql`CREATE DATABASE IF NOT EXISTS test_policy_platform`.execute(root);
  await root.destroy();

  tenantDb = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'test_policy_tenant',
  } as never) as never;
  await sql`USE test_policy_tenant`.execute(tenantDb);
  await upTenant0001(tenantDb);
  await upTenant0004(tenantDb);
  await upTenant0005(tenantDb);
  await upTenant0006(tenantDb);
  await upTenant0008(tenantDb);
  await upTenant0014(tenantDb);
  await upTenant0017(tenantDb);

  platformDb = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'test_policy_platform',
  } as never) as never;
  await sql`USE test_policy_platform`.execute(platformDb);
  await upPlatform0002(platformDb);
  await upPlatform0007(platformDb);
  await upPlatform0013(platformDb);

  const provider = new FakePaymentProvider();
  const reg = await registerPayee(tenantDb, provider, {
    tenantId: TENANT_ID,
    level: 'business',
    ownerRef: BIZ_ID,
    holderKind: 'pj',
    holderName: 'Salão Política LTDA',
    holderDocument: '12345678000199',
    bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
    actor,
  });
  businessPayeeId = reg.payee_id;
  await applyPayeeWebhookState(tenantDb, {
    tenantId: TENANT_ID,
    pspRecipientRef: reg.psp_recipient_ref,
    state: 'active',
    correlationId: randomUUID(),
  });
}, 120_000);

afterAll(async () => {
  await tenantDb?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

describe('US5 — Execução de multa e devolução proporcional conforme política (T039–T041)', () => {
  it('cancelamento gratuito ou pelo estabelecimento devolve 100% do sinal e desfaz o split integralmente (REQ-PAG-050, SC-006)', async () => {
    const provider = new FakePaymentProvider();
    const appointmentId = makeId('apt');
    const consumerId = randomUUID();
    const seeded = await seedDepositWithSplit({
      appointmentId,
      consumerId,
      grossCents: 10000n,
      pspFeeCents: 400n,
      takeRateBps: 1000,
    });

    const results = await refundAppointmentDepositOnCancel(
      { tenantDb, provider },
      {
        tenantId: TENANT_ID,
        appointmentId,
        reason: 'business_cancel',
        correlationId: randomUUID(),
      },
    );

    expect(results).toHaveLength(1);
    expect(results[0]!.refundGrossCents).toBe(10000n);
    expect(results[0]!.paymentState).toBe('refunded');
    expect(results[0]!.alreadyRefunded).toBe(false);

    const paymentRow = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', seeded.paymentId)
      .executeTakeFirstOrThrow();
    expect(paymentRow.state).toBe('refunded');

    const refundRow = await tenantDb
      .selectFrom('payments_refund')
      .select(['origin', 'state', 'amount_cents'])
      .where('id', '=', results[0]!.refundId)
      .executeTakeFirstOrThrow();
    expect(refundRow.origin).toBe('policy');
    expect(refundRow.state).toBe('settled');
    expect(BigInt(refundRow.amount_cents)).toBe(10000n);

    // Split original parts must remain immutable (never UPDATE amount_cents directly)
    const partsAfter = await tenantDb
      .selectFrom('payments_split_part')
      .select(['id', 'amount_cents'])
      .where('split_id', '=', seeded.splitId)
      .execute();
    expect(
      partsAfter.map((r) => ({ id: String(r.id), amount_cents: String(r.amount_cents) })),
    ).toEqual(seeded.originalParts);

    // Outbox event payments.refund.succeeded.v1 emitted without PII
    const outboxRow = await tenantDb
      .selectFrom('payments_outbox')
      .select(['event_type', 'payload'])
      .where('event_type', '=', 'payments.refund.succeeded.v1')
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirstOrThrow();
    const payload =
      typeof outboxRow.payload === 'string' ? JSON.parse(outboxRow.payload) : outboxRow.payload;
    expect(payload.data.payment_id).toBe(seeded.paymentId);
    expect(payload.data.amount_cents).toBe(10000);

    await assertLedgerBalanced();
  });

  it('multa menor que o sinal retém apenas a multa e devolve o restante com estorno proporcional do split (REQ-PAG-051)', async () => {
    const provider = new FakePaymentProvider();
    const appointmentId = makeId('apt');
    const consumerId = randomUUID();
    const seeded = await seedDepositWithSplit({
      appointmentId,
      consumerId,
      grossCents: 10000n,
      pspFeeCents: 0n,
      takeRateBps: 1000, // 1000 koovela_take, 9000 business
    });

    const feeId = makeId('fee');
    const res = await handlePolicyFeeChanged(
      { tenantDb, platformDb, provider },
      {
        event_id: randomUUID(),
        event_type: 'scheduling.policy_fee.changed.v1',
        tenant_id: TENANT_ID,
        correlation_id: randomUUID(),
        data: {
          fee_id: feeId,
          appointment_id: appointmentId,
          kind: 'late_cancel',
          state: 'applied',
          amount: { amount_cents: 4000, currency: 'BRL' },
          form: 'retain_deposit',
        },
      },
    );

    expect(res.action).toBe('retained_with_partial_refund');
    expect(res.retainedCents).toBe(4000n);
    expect(res.refundedCents).toBe(6000n);
    expect(res.chargedCents).toBe(0n);

    const paymentRow = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', seeded.paymentId)
      .executeTakeFirstOrThrow();
    expect(paymentRow.state).toBe('partially_refunded');

    // Proportional reversal of 6000 out of 10000: koovela_take = 600, business = 5400
    const journalRow = await tenantDb
      .selectFrom('payments_journal')
      .select(['id', 'kind'])
      .where('reference_id', '=', res.refundIds[0]!)
      .executeTakeFirstOrThrow();
    expect(journalRow.kind).toBe('refund_settled');

    const postings = await tenantDb
      .selectFrom('payments_posting')
      .select(['account_code', 'amount_cents'])
      .where('journal_id', '=', journalRow.id)
      .execute();

    const byAccount = new Map(postings.map((p) => [String(p.account_code), BigInt(p.amount_cents)]));
    expect(byAccount.get('psp_receivable')).toBe(-6000n);
    expect(byAccount.get('koovela_fee_revenue')).toBe(600n);
    expect(byAccount.get('merchant_payable')).toBe(5400n);

    await assertLedgerBalanced();
  });

  it('retain_deposit_and_charge_card sem consent_fee_at não cobra o cartão salvo (REQ-PAG-027)', async () => {
    const provider = new FakePaymentProvider();
    const createPaymentSpy = vi.spyOn(provider, 'createPayment');

    const appointmentId = makeId('apt');
    const consumerId = makeId('con');
    const cardNoConsentId = makeId('crd');

    await platformDb
      .insertInto('payments_saved_card')
      .values({
        id: cardNoConsentId,
        consumer_id: consumerId,
        psp_card_token: 'tok_no_fee_consent',
        brand: 'mastercard',
        last4: '1111',
        exp_month: 12,
        exp_year: 2032,
        consent_purchase_at: new Date(),
        consent_fee_at: null,
      })
      .execute();

    await seedDepositWithSplit({
      appointmentId,
      consumerId,
      grossCents: 3000n,
      pspFeeCents: 0n,
    });

    const res = await handlePolicyFeeChanged(
      { tenantDb, platformDb, provider },
      {
        event_id: randomUUID(),
        event_type: 'scheduling.policy_fee.changed.v1',
        tenant_id: TENANT_ID,
        data: {
          fee_id: makeId('fee'),
          appointment_id: appointmentId,
          consumer_id: consumerId,
          saved_card_id: cardNoConsentId,
          kind: 'no_show',
          state: 'applied',
          amount: { amount_cents: 5000, currency: 'BRL' },
          form: 'retain_deposit_and_charge_card',
        },
      },
    );

    expect(res.action).toBe('skipped_no_fee_consent');
    expect(res.retainedCents).toBe(3000n);
    expect(res.chargedCents).toBe(0n);
    expect(res.feePaymentId).toBeNull();
    expect(createPaymentSpy).not.toHaveBeenCalled();

    await assertLedgerBalanced();
  });

  it('retain_deposit_and_charge_card com consent_fee_at cobra a diferença e waived/reverted devolve e desfaz o split (REQ-PAG-050, REQ-PAG-055)', async () => {
    const provider = new FakePaymentProvider();
    const appointmentId = makeId('apt');
    const consumerId = makeId('con');
    const cardWithConsentId = makeId('crd');
    const feeId = makeId('fee');

    await platformDb
      .insertInto('payments_saved_card')
      .values({
        id: cardWithConsentId,
        consumer_id: consumerId,
        psp_card_token: 'tok_with_fee_consent',
        brand: 'visa',
        last4: '4242',
        exp_month: 12,
        exp_year: 2032,
        consent_purchase_at: new Date(),
        consent_fee_at: new Date(),
      })
      .execute();

    await seedDepositWithSplit({
      appointmentId,
      consumerId,
      grossCents: 3000n,
      pspFeeCents: 0n,
    });

    const applied = await handlePolicyFeeChanged(
      { tenantDb, platformDb, provider },
      {
        event_id: randomUUID(),
        event_type: 'scheduling.policy_fee.changed.v1',
        tenant_id: TENANT_ID,
        data: {
          fee_id: feeId,
          appointment_id: appointmentId,
          kind: 'no_show',
          state: 'applied',
          amount: { amount_cents: 5000, currency: 'BRL' },
          form: 'retain_deposit_and_charge_card',
        },
      },
    );

    expect(applied.action).toBe('charged_saved_card');
    expect(applied.retainedCents).toBe(3000n);
    expect(applied.chargedCents).toBe(2000n);
    expect(applied.feePaymentId).toBeTruthy();

    // Now waive/revert the fee (abono ou contestação aceita)
    const waived = await handlePolicyFeeChanged(
      { tenantDb, platformDb, provider },
      {
        event_id: randomUUID(),
        event_type: 'scheduling.policy_fee.changed.v1',
        tenant_id: TENANT_ID,
        data: {
          fee_id: feeId,
          appointment_id: appointmentId,
          kind: 'no_show',
          state: 'reverted',
          amount: { amount_cents: 5000, currency: 'BRL' },
          reason: 'dispute_accepted',
        },
      },
    );

    expect(waived.action).toBe('refunded_on_reverted');
    expect(waived.refundedCents).toBe(5000n);
    expect(waived.refundIds).toHaveLength(2);

    const paymentsAfter = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('appointment_id', '=', appointmentId)
      .execute();
    expect(paymentsAfter.every((p) => p.state === 'refunded')).toBe(true);

    // Duplicate reverted event must be strictly idempotent
    const duplicate = await handlePolicyFeeChanged(
      { tenantDb, platformDb, provider },
      {
        event_id: randomUUID(),
        event_type: 'scheduling.policy_fee.changed.v1',
        tenant_id: TENANT_ID,
        data: {
          fee_id: feeId,
          appointment_id: appointmentId,
          kind: 'no_show',
          state: 'reverted',
          amount: { amount_cents: 5000, currency: 'BRL' },
          reason: 'dispute_accepted',
        },
      },
    );
    expect(duplicate.refundedCents).toBe(0n);
    expect(duplicate.refundIds).toHaveLength(0);

    await assertLedgerBalanced();
  });

  it('idempotência na entrega duplicada de scheduling.policy_fee.changed (retain_deposit com multa < sinal)', async () => {
    const provider = new FakePaymentProvider();
    const refundSpy = vi.spyOn(provider, 'refundPayment');
    const appointmentId = makeId('apt');
    const consumerId = randomUUID();
    const feeId = makeId('fee');

    await seedDepositWithSplit({
      appointmentId,
      consumerId,
      grossCents: 8000n,
      pspFeeCents: 0n,
    });

    const eventPayload = {
      event_id: randomUUID(),
      event_type: 'scheduling.policy_fee.changed.v1' as const,
      tenant_id: TENANT_ID,
      data: {
        fee_id: feeId,
        appointment_id: appointmentId,
        kind: 'late_cancel' as const,
        state: 'applied' as const,
        amount: { amount_cents: 3000, currency: 'BRL' },
        form: 'retain_deposit' as const,
      },
    };

    const first = await handlePolicyFeeChanged({ tenantDb, platformDb, provider }, eventPayload);
    expect(first.refundedCents).toBe(5000n);
    expect(refundSpy).toHaveBeenCalledTimes(1);

    const second = await handlePolicyFeeChanged({ tenantDb, platformDb, provider }, eventPayload);
    expect(second.refundedCents).toBe(0n);
    expect(second.retainedCents).toBe(3000n);
    expect(refundSpy).toHaveBeenCalledTimes(1);

    const refundRows = await tenantDb
      .selectFrom('payments_refund')
      .select(['id'])
      .where('id', '=', first.refundIds[0]!)
      .execute();
    expect(refundRows).toHaveLength(1);

    await assertLedgerBalanced();
  });

  it('conservação telescópica do split em devoluções parciais em 2 e 3 etapas até 100% (T041)', async () => {
    const provider = new FakePaymentProvider();

    // Case A: 2-step partial + remaining (51 + 49 on gross=100, pspFee=3, net=97)
    const apt2 = makeId('apt');
    const seeded2 = await seedDepositWithSplit({
      appointmentId: apt2,
      consumerId: randomUUID(),
      grossCents: 100n,
      pspFeeCents: 3n,
      takeRateBps: 1031, // 10 koovela_take, 87 business
    });

    const r2a = await executePolicyRefund(
      { tenantDb, provider },
      {
        tenantId: TENANT_ID,
        paymentId: seeded2.paymentId,
        refundGrossCents: money(51n),
        origin: 'policy',
        idempotencyKey: `tel2a:${seeded2.paymentId}`,
        reason: 'partial_1',
        correlationId: randomUUID(),
        appointmentId: apt2,
      },
    );
    const r2b = await executePolicyRefund(
      { tenantDb, provider },
      {
        tenantId: TENANT_ID,
        paymentId: seeded2.paymentId,
        refundGrossCents: money(49n),
        origin: 'dispute',
        idempotencyKey: `tel2b:${seeded2.paymentId}`,
        reason: 'partial_2',
        correlationId: randomUUID(),
        appointmentId: apt2,
      },
    );

    const journals2 = await tenantDb
      .selectFrom('payments_journal')
      .select(['id'])
      .where('reference_id', 'in', [seeded2.paymentId, r2a.refundId, r2b.refundId])
      .execute();
    const postings2 = await tenantDb
      .selectFrom('payments_posting')
      .select(['account_code', 'amount_cents'])
      .where(
        'journal_id',
        'in',
        journals2.map((j) => String(j.id)),
      )
      .execute();
    const netByAccount2 = new Map<string, bigint>();
    for (const p of postings2) {
      const code = String(p.account_code);
      netByAccount2.set(code, (netByAccount2.get(code) ?? 0n) + BigInt(p.amount_cents));
    }
    expect(netByAccount2.get('psp_receivable')).toBe(0n);
    expect(netByAccount2.get('koovela_fee_revenue')).toBe(0n);
    expect(netByAccount2.get('merchant_payable')).toBe(0n);

    // Case B: 3-step partial refunds (34 + 34 + 32 on gross=100, pspFee=3, net=97)
    const apt3 = makeId('apt');
    const seeded3 = await seedDepositWithSplit({
      appointmentId: apt3,
      consumerId: randomUUID(),
      grossCents: 100n,
      pspFeeCents: 3n,
      takeRateBps: 1031,
    });

    const r3a = await executePolicyRefund(
      { tenantDb, provider },
      {
        tenantId: TENANT_ID,
        paymentId: seeded3.paymentId,
        refundGrossCents: money(34n),
        origin: 'policy',
        idempotencyKey: `tel3a:${seeded3.paymentId}`,
        reason: 'step_1',
        correlationId: randomUUID(),
        appointmentId: apt3,
      },
    );
    const r3b = await executePolicyRefund(
      { tenantDb, provider },
      {
        tenantId: TENANT_ID,
        paymentId: seeded3.paymentId,
        refundGrossCents: money(34n),
        origin: 'policy',
        idempotencyKey: `tel3b:${seeded3.paymentId}`,
        reason: 'step_2',
        correlationId: randomUUID(),
        appointmentId: apt3,
      },
    );
    const r3c = await executePolicyRefund(
      { tenantDb, provider },
      {
        tenantId: TENANT_ID,
        paymentId: seeded3.paymentId,
        refundGrossCents: money(32n),
        origin: 'dispute',
        idempotencyKey: `tel3c:${seeded3.paymentId}`,
        reason: 'step_3',
        correlationId: randomUUID(),
        appointmentId: apt3,
      },
    );

    const journals3 = await tenantDb
      .selectFrom('payments_journal')
      .select(['id'])
      .where('reference_id', 'in', [seeded3.paymentId, r3a.refundId, r3b.refundId, r3c.refundId])
      .execute();
    const postings3 = await tenantDb
      .selectFrom('payments_posting')
      .select(['account_code', 'amount_cents'])
      .where(
        'journal_id',
        'in',
        journals3.map((j) => String(j.id)),
      )
      .execute();
    const netByAccount3 = new Map<string, bigint>();
    for (const p of postings3) {
      const code = String(p.account_code);
      netByAccount3.set(code, (netByAccount3.get(code) ?? 0n) + BigInt(p.amount_cents));
    }
    expect(netByAccount3.get('psp_receivable')).toBe(0n);
    expect(netByAccount3.get('koovela_fee_revenue')).toBe(0n);
    expect(netByAccount3.get('merchant_payable')).toBe(0n);

    await assertLedgerBalanced();
  });

  it('persiste payments_refund (failed) e outbox payments.refund.failed.v1 quando PSP falha, e trata pending idempotentemente (T041)', async () => {
    const failingProvider = new FakePaymentProvider();
    vi.spyOn(failingProvider, 'refundPayment').mockRejectedValueOnce(new Error('psp_timeout'));

    const aptFail = makeId('apt');
    const seededFail = await seedDepositWithSplit({
      appointmentId: aptFail,
      consumerId: randomUUID(),
      grossCents: 5000n,
      pspFeeCents: 100n,
    });

    const failKey = `fail_ref:${seededFail.paymentId}`;
    await expect(
      executePolicyRefund(
        { tenantDb, provider: failingProvider },
        {
          tenantId: TENANT_ID,
          paymentId: seededFail.paymentId,
          refundGrossCents: money(5000n),
          origin: 'policy',
          idempotencyKey: failKey,
          reason: 'business_cancel',
          correlationId: randomUUID(),
          appointmentId: aptFail,
        },
      ),
    ).rejects.toThrow('psp_timeout');

    const failedRow = await tenantDb
      .selectFrom('payments_refund')
      .select(['id', 'state'])
      .where('idempotency_key', '=', failKey)
      .executeTakeFirstOrThrow();
    expect(failedRow.state).toBe('failed');

    const failedOutbox = await tenantDb
      .selectFrom('payments_outbox')
      .select(['event_type', 'payload'])
      .where('event_type', '=', 'payments.refund.failed.v1')
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirstOrThrow();
    const failPayload =
      typeof failedOutbox.payload === 'string'
        ? JSON.parse(failedOutbox.payload)
        : failedOutbox.payload;
    expect(failPayload.data.refund_id).toBe(failedRow.id);
    expect(failPayload.data.payment_id).toBe(seededFail.paymentId);

    // Pending PSP response must not settle ledger or payment state and must be idempotent on retry
    const pendingProvider = new FakePaymentProvider();
    const pendingSpy = vi
      .spyOn(pendingProvider, 'refundPayment')
      .mockResolvedValue({ pspRefundRef: 'ref_pend_1', status: 'pending' });

    const aptPend = makeId('apt');
    const seededPend = await seedDepositWithSplit({
      appointmentId: aptPend,
      consumerId: randomUUID(),
      grossCents: 4000n,
      pspFeeCents: 0n,
    });
    const pendKey = `pend_ref:${seededPend.paymentId}`;

    const p1 = await executePolicyRefund(
      { tenantDb, provider: pendingProvider },
      {
        tenantId: TENANT_ID,
        paymentId: seededPend.paymentId,
        refundGrossCents: money(2000n),
        origin: 'policy',
        idempotencyKey: pendKey,
        reason: 'async_refund',
        correlationId: randomUUID(),
        appointmentId: aptPend,
      },
    );
    expect(p1.refundState).toBe('pending');
    expect(p1.paymentState).toBe('approved');
    expect(p1.journalId).toBeNull();
    expect(p1.alreadyRefunded).toBe(false);

    const p2 = await executePolicyRefund(
      { tenantDb, provider: pendingProvider },
      {
        tenantId: TENANT_ID,
        paymentId: seededPend.paymentId,
        refundGrossCents: money(2000n),
        origin: 'policy',
        idempotencyKey: pendKey,
        reason: 'async_refund',
        correlationId: randomUUID(),
        appointmentId: aptPend,
      },
    );
    expect(p2.refundState).toBe('pending');
    expect(p2.alreadyRefunded).toBe(true);
    expect(pendingSpy).toHaveBeenCalledTimes(1);

    await assertLedgerBalanced();
  });

  it('fallback para outro cartão com consent_fee_at, replay com deposit_refund sem retainedCents negativo, e replay de card_charge_refused (T040)', async () => {
    const provider = new FakePaymentProvider();
    const consumerId = makeId('con');
    const cardNoConsentId = makeId('crd');
    const cardWithConsentId = makeId('crd');

    await platformDb
      .insertInto('payments_saved_card')
      .values([
        {
          id: cardNoConsentId,
          consumer_id: consumerId,
          psp_card_token: 'tok_card_a_no_consent',
          brand: 'mastercard',
          last4: '1111',
          exp_month: 12,
          exp_year: 2032,
          consent_purchase_at: new Date(),
          consent_fee_at: null,
        },
        {
          id: cardWithConsentId,
          consumer_id: consumerId,
          psp_card_token: 'tok_card_b_with_consent',
          brand: 'visa',
          last4: '4242',
          exp_month: 12,
          exp_year: 2032,
          consent_purchase_at: new Date(),
          consent_fee_at: new Date(),
        },
      ])
      .execute();

    // Seed deposit paid with cardNoConsentId (consent_fee_at: null)
    const aptFallback = makeId('apt');
    const depId = makeId('pay');
    await tenantDb
      .insertInto('payments_payment')
      .values({
        id: depId,
        appointment_id: aptFallback,
        consumer_id: consumerId,
        saved_card_id: cardNoConsentId,
        kind: 'deposit',
        method: 'card',
        state: 'approved',
        amount_cents: '3000',
        psp_fee_cents: '0',
        idempotency_key: `seed_${depId}`,
        psp_payment_ref: `psp_${depId}`,
        last_psp_event_at: new Date(),
      })
      .execute();

    const fallbackRes = await handlePolicyFeeChanged(
      { tenantDb, platformDb, provider },
      {
        event_id: randomUUID(),
        event_type: 'scheduling.policy_fee.changed.v1',
        tenant_id: TENANT_ID,
        data: {
          fee_id: makeId('fee'),
          appointment_id: aptFallback,
          kind: 'no_show',
          state: 'applied',
          amount: { amount_cents: 5000, currency: 'BRL' },
          form: 'retain_deposit_and_charge_card',
        },
      },
    );
    expect(fallbackRes.action).toBe('charged_saved_card');
    expect(fallbackRes.chargedCents).toBe(2000n);

    // Duplicate applied event with explicit deposit_refund must not yield negative retainedCents
    const aptDup = makeId('apt');
    await seedDepositWithSplit({
      appointmentId: aptDup,
      consumerId: randomUUID(),
      grossCents: 10000n,
      pspFeeCents: 0n,
    });
    const dupEvent = {
      event_id: randomUUID(),
      event_type: 'scheduling.policy_fee.changed.v1' as const,
      tenant_id: TENANT_ID,
      data: {
        fee_id: makeId('fee'),
        appointment_id: aptDup,
        kind: 'late_cancel' as const,
        state: 'applied' as const,
        amount: { amount_cents: 4000, currency: 'BRL' },
        form: 'retain_deposit' as const,
        deposit_refund: { amount_cents: 6000, currency: 'BRL' },
      },
    };
    const firstDup = await handlePolicyFeeChanged({ tenantDb, platformDb, provider }, dupEvent);
    expect(firstDup.retainedCents).toBe(4000n);
    expect(firstDup.refundedCents).toBe(6000n);

    const secondDup = await handlePolicyFeeChanged({ tenantDb, platformDb, provider }, dupEvent);
    expect(secondDup.retainedCents).toBe(4000n);
    expect(secondDup.refundedCents).toBe(0n);

    // card_charge_refused replay must stay card_charge_refused (not already_charged)
    const refusedProvider = new FakePaymentProvider();
    vi.spyOn(refusedProvider, 'createPayment').mockResolvedValue({
      pspPaymentRef: 'psp_refused_1',
      status: 'refused',
    });
    const aptRefused = makeId('apt');
    const refusedEvent = {
      event_id: randomUUID(),
      event_type: 'scheduling.policy_fee.changed.v1' as const,
      tenant_id: TENANT_ID,
      data: {
        fee_id: makeId('fee'),
        appointment_id: aptRefused,
        consumer_id: consumerId,
        saved_card_id: cardWithConsentId,
        kind: 'no_show' as const,
        state: 'applied' as const,
        amount: { amount_cents: 5000, currency: 'BRL' },
        form: 'retain_deposit_and_charge_card' as const,
      },
    };
    const ref1 = await handlePolicyFeeChanged(
      { tenantDb, platformDb, provider: refusedProvider },
      refusedEvent,
    );
    expect(ref1.action).toBe('card_charge_refused');
    const ref2 = await handlePolicyFeeChanged(
      { tenantDb, platformDb, provider: refusedProvider },
      refusedEvent,
    );
    expect(ref2.action).toBe('card_charge_refused');
    expect(ref2.chargedCents).toBe(0n);

    await assertLedgerBalanced();
  });
});

import { createHmac, randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { buildRefundWebhookEvent, FakePaymentProvider } from '@koovela/platform-payments';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { up as upTenant0001 } from '../../migrations/0001_tenant.ts';
import { up as upTenant0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as upTenant0005 } from '../../migrations/0005_relax_split_part_checks.ts';
import { up as upTenant0006 } from '../../migrations/0006_checkout_tenant.ts';
import { up as upTenant0008 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as upTenant0009 } from '../../migrations/0009_on_site_and_payment_requests.ts';
import { up as upTenant0010 } from '../../migrations/0010_us6_refunds_chargebacks.ts';
import { up as upTenant0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { up as upTenant0017 } from '../../migrations/0017_payee_owner_id.ts';
import {
  handleChargebackWebhookEvent,
  listChargebacks,
  type ChargebackOpenedNotification,
} from '../chargebacks/chargebacks.ts';
import {
  createPaymentWebhookEventHandler,
  OutOfOrderWebhookError,
  registerWebhookRoutes,
} from '../http/webhooks.ts';
import { recordOnSitePayment, voidOnSitePayment } from '../on-site/on-site.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { buildAndPersistSplit } from '../split/build.ts';
import { createKyselyWebhookStore } from '../webhooks/kysely-stores.ts';
import { executeManualRefund } from './manual.ts';
import { executePolicyRefund } from './policy-refund.ts';

const TENANT_ID = '01900000-0000-7000-8000-000000000061';
const BIZ_ID = 'biz_us6_01_0000001_0000001';
const FEE_CFG_ID = 'fcv_us6_01_0000001_0000001';
const WEBHOOK_SECRET = 'us6-webhook-secret';
const NOW = new Date('2026-12-17T12:00:00.000Z');
const NOW_SEC = Math.floor(NOW.getTime() / 1000);

const ownerActor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'owner' as const,
  authTime: NOW_SEC - 30,
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tenantDb: Kysely<any>;
let businessPayeeId: string;

function makeId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

async function seedApprovedPaymentWithSplit(opts: {
  readonly grossCents: bigint;
  readonly pspFeeCents: bigint;
  readonly takeRateBps?: number;
  readonly bookingFeeCents?: bigint;
  readonly professionalPayeeId?: string | null;
  readonly commissionCents?: bigint;
  readonly splitPartStatusOverride?: 'pending_payee' | 'settled';
}): Promise<{ paymentId: string; appointmentId: string; pspPaymentRef: string; splitId: string | null }> {
  const paymentId = makeId('pay');
  const appointmentId = makeId('apt');
  const consumerId = randomUUID();
  const pspPaymentRef = `psp_${paymentId}`;

  await tenantDb
    .insertInto('payments_payment')
    .values({
      id: paymentId,
      appointment_id: appointmentId,
      consumer_id: consumerId,
      kind: 'full',
      method: 'pix',
      state: 'approved',
      amount_cents: opts.grossCents.toString(),
      psp_fee_cents: opts.pspFeeCents.toString(),
      idempotency_key: `seed_${paymentId}`,
      psp_payment_ref: pspPaymentRef,
      last_psp_event_at: NOW,
    })
    .execute();

  if (opts.grossCents === 0n) {
    return { paymentId, appointmentId, pspPaymentRef, splitId: null };
  }

  const splitRes = await tenantDb.transaction().execute((trx) =>
    buildAndPersistSplit(trx, {
      paymentId,
      grossCents: opts.grossCents,
      pspFeeCents: opts.pspFeeCents,
      feeConfigVersionId: FEE_CFG_ID,
      takeRateBps: opts.takeRateBps ?? 1000,
      bookingFeeCents: opts.bookingFeeCents ?? 0n,
      businessPayeeId,
      ...(opts.professionalPayeeId
        ? {
            professionalId: 'pro_us6_01_0000001_0000001',
            professionalHasActivePayee: true,
            professionalPayeeId: opts.professionalPayeeId,
            commissionCents: opts.commissionCents ?? 2000n,
          }
        : {}),
    }),
  );

  if (splitRes.splitId && opts.splitPartStatusOverride) {
    await tenantDb
      .updateTable('payments_split_part')
      .set({ status: opts.splitPartStatusOverride })
      .where('split_id', '=', splitRes.splitId)
      .where('payee_id', 'is not', null)
      .execute();
  }

  return { paymentId, appointmentId, pspPaymentRef, splitId: splitRes.splitId };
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
  for (const [jId, sum] of byJournal) {
    expect(sum, `journal ${jId} unbalanced`).toBe(0n);
  }
}

async function postSignedWebhook(
  app: FastifyInstance,
  eventBody: {
    readonly id: string;
    readonly type: string;
    readonly occurredAt: string;
    readonly payload: object;
  },
) {
  const sig = createHmac('sha256', WEBHOOK_SECRET)
    .update(JSON.stringify(eventBody))
    .digest('hex');
  return app.inject({
    method: 'POST',
    url: '/v1/webhooks/psp/fake',
    headers: { 'x-psp-signature': sig },
    payload: eventBody,
  });
}

function parseJson(val: unknown): Record<string, unknown> {
  return (typeof val === 'string' ? JSON.parse(val) : val) as Record<string, unknown>;
}

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  });
  await sql`CREATE DATABASE IF NOT EXISTS test_refunds_tenant`.execute(root);
  await root.destroy();

  tenantDb = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'test_refunds_tenant',
  } as never) as never;
  await sql`USE test_refunds_tenant`.execute(tenantDb);
  await upTenant0001(tenantDb);
  await upTenant0004(tenantDb);
  await upTenant0005(tenantDb);
  await upTenant0006(tenantDb);
  await upTenant0008(tenantDb);
  await upTenant0009(tenantDb);
  await upTenant0010(tenantDb);
  await upTenant0014(tenantDb);
  await upTenant0017(tenantDb);

  const provider = new FakePaymentProvider();
  const reg = await registerPayee(tenantDb, provider, {
    tenantId: TENANT_ID,
    level: 'business',
    ownerRef: BIZ_ID,
    holderKind: 'pj',
    holderName: 'Salão Estorno LTDA',
    holderDocument: '12345678000199',
    bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
    actor: ownerActor,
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
  await mysql?.stop();
});

describe('US6 — Estorno manual, débito de repasse e chargeback (T043, MySQL Testcontainers)', () => {
  it('estorno manual parcial reverte split proporcionalmente, audita, emite outbox, replay reconstrói reversed_parts, conflito 409 e fecha 100% telescopicamente', async () => {
    const provider = new FakePaymentProvider();
    const refundSpy = vi.spyOn(provider, 'refundPayment');

    // gross = 10000, pspFee = 400 -> net = 9600; takeRate 10% = 1000; business = 8600
    const seeded = await seedApprovedPaymentWithSplit({
      grossCents: 10_000n,
      pspFeeCents: 400n,
      takeRateBps: 1000,
      splitPartStatusOverride: 'pending_payee',
    });

    const step1 = await executeManualRefund(
      { tenantDb, provider, now: () => NOW },
      {
        tenantId: TENANT_ID,
        paymentId: seeded.paymentId,
        amountCents: 4_000n,
        reason: 'Estorno parcial acordado com cliente',
        idempotencyKey: `man_1:${seeded.paymentId}`,
        actor: ownerActor,
      },
    );

    expect(step1.payment_id).toBe(seeded.paymentId);
    expect(step1.state).toBe('settled');
    expect(step1.amount).toEqual({ amount_cents: 4_000, currency: 'BRL' });
    expect(step1.reason).toBe('Estorno parcial acordado com cliente');
    expect(step1.psp_refund_ref).toMatch(/^fake_ref_/);
    expect(step1.already_refunded).toBe(false);
    expect(step1.payout_debt_created).toBe(false);
    expect(step1.reversed_parts.length).toBeGreaterThan(0);

    const refundRow1 = await tenantDb
      .selectFrom('payments_refund')
      .select(['origin', 'state', 'amount_cents', 'actor_id', 'reason'])
      .where('id', '=', step1.refund_id)
      .executeTakeFirstOrThrow();
    expect(refundRow1.origin).toBe('manual');
    expect(refundRow1.state).toBe('settled');
    expect(BigInt(refundRow1.amount_cents)).toBe(4_000n);
    expect(refundRow1.actor_id).toBe(ownerActor.id);
    expect(refundRow1.reason).toBe('Estorno parcial acordado com cliente');

    const paymentAfter1 = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', seeded.paymentId)
      .executeTakeFirstOrThrow();
    expect(paymentAfter1.state).toBe('partially_refunded');

    const outboxRows = await tenantDb
      .selectFrom('payments_outbox')
      .select(['event_type', 'exchange', 'payload'])
      .execute();

    const refundOutbox = outboxRows.find((r) => {
      if (r.event_type !== 'payments.refund.succeeded.v1') return false;
      const p = parseJson(r.payload);
      return (p.data as Record<string, unknown>)?.refund_id === step1.refund_id;
    });
    expect(refundOutbox).toBeDefined();
    expect(refundOutbox!.exchange).toBe('payments.events');

    const auditOutbox = outboxRows.find((r) => {
      if (r.event_type !== 'audit.record.appended.v1') return false;
      const p = parseJson(r.payload);
      const rec = (p.data as Record<string, unknown>)?.record as Record<string, unknown> | undefined;
      return (rec?.target as Record<string, unknown> | undefined)?.id === step1.refund_id;
    });
    expect(auditOutbox).toBeDefined();
    expect(auditOutbox!.exchange).toBe('audit.records');
    const auditPayload = parseJson(auditOutbox!.payload);
    const auditRecord = (auditPayload.data as Record<string, unknown>).record as Record<string, unknown>;
    expect(auditRecord.category).toBe('financial');
    expect(auditRecord.action).toBe('payments.refund.manual');
    expect((auditRecord.actor as Record<string, unknown>).id).toBe(ownerActor.id);

    // Idempotent replay does not call PSP again and reconstructs reversed_parts & payout_debt_created
    const replay = await executeManualRefund(
      { tenantDb, provider, now: () => NOW },
      {
        tenantId: TENANT_ID,
        paymentId: seeded.paymentId,
        amountCents: 4_000n,
        reason: 'Estorno parcial acordado com cliente',
        idempotencyKey: `man_1:${seeded.paymentId}`,
        actor: ownerActor,
      },
    );
    expect(replay.refund_id).toBe(step1.refund_id);
    expect(replay.already_refunded).toBe(true);
    expect(replay.payout_debt_created).toBe(false);
    expect(replay.reversed_parts.length).toBeGreaterThan(0);
    expect(replay.reversed_parts).toEqual(step1.reversed_parts);
    expect(refundSpy).toHaveBeenCalledTimes(1);

    // Idempotency conflict (409) when reusing key with different amount or payment_id
    await expect(
      executeManualRefund(
        { tenantDb, provider, now: () => NOW },
        {
          tenantId: TENANT_ID,
          paymentId: seeded.paymentId,
          amountCents: 3_500n,
          reason: 'Tentativa com outro valor na mesma chave',
          idempotencyKey: `man_1:${seeded.paymentId}`,
          actor: ownerActor,
        },
      ),
    ).rejects.toMatchObject({ status: 409, code: 'payments.idempotency_conflict' });

    await expect(
      executeManualRefund(
        { tenantDb, provider, now: () => NOW },
        {
          tenantId: TENANT_ID,
          paymentId: makeId('pay'),
          amountCents: 4_000n,
          reason: 'Tentativa com outro pagamento na mesma chave',
          idempotencyKey: `man_1:${seeded.paymentId}`,
          actor: ownerActor,
        },
      ),
    ).rejects.toMatchObject({ status: 409, code: 'payments.idempotency_conflict' });

    // Exceeds remaining refundable (6000) -> 422
    await expect(
      executeManualRefund(
        { tenantDb, provider, now: () => NOW },
        {
          tenantId: TENANT_ID,
          paymentId: seeded.paymentId,
          amountCents: 6_001n,
          reason: 'Tentativa acima do saldo reembolsável',
          idempotencyKey: `man_exceed:${seeded.paymentId}`,
          actor: ownerActor,
        },
      ),
    ).rejects.toMatchObject({ status: 422, code: 'payments.refund_exceeds_refundable' });

    // Complete remaining 6000 -> total reversed split === 9600 (1000 koovela_take + 8600 business)
    const step2 = await executeManualRefund(
      { tenantDb, provider, now: () => NOW },
      {
        tenantId: TENANT_ID,
        paymentId: seeded.paymentId,
        amountCents: 6_000n,
        reason: 'Estorno do saldo restante',
        idempotencyKey: `man_2:${seeded.paymentId}`,
        actor: ownerActor,
      },
    );
    expect(step2.already_refunded).toBe(false);

    const paymentAfter2 = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', seeded.paymentId)
      .executeTakeFirstOrThrow();
    expect(paymentAfter2.state).toBe('refunded');

    const journals = await tenantDb
      .selectFrom('payments_journal')
      .select(['id'])
      .where('reference_id', 'in', [seeded.paymentId, step1.refund_id, step2.refund_id])
      .execute();
    const postings = await tenantDb
      .selectFrom('payments_posting')
      .select(['account_code', 'amount_cents'])
      .where(
        'journal_id',
        'in',
        journals.map((j) => String(j.id)),
      )
      .execute();

    const netByAccount = new Map<string, bigint>();
    for (const p of postings) {
      const code = String(p.account_code);
      netByAccount.set(code, (netByAccount.get(code) ?? 0n) + BigInt(p.amount_cents));
    }
    expect(netByAccount.get('psp_receivable')).toBe(0n);
    expect(netByAccount.get('koovela_fee_revenue')).toBe(0n);

    await assertLedgerBalanced();
  });

  it('REQ-PAG-053: quando parte do split já foi repassada/liquidada ao recebedor, grava payments_payout_debt, payee_payout_debt balanceado e replay preserva payout_debt_created', async () => {
    const provider = new FakePaymentProvider();
    // buildAndPersistSplit persists business part with status='settled' and payee_id=businessPayeeId
    const seeded = await seedApprovedPaymentWithSplit({
      grossCents: 10_000n,
      pspFeeCents: 400n,
      takeRateBps: 1000, // net=9600: koovela_take=1000, business=8600 (settled)
    });

    const idemKey = `man_debt:${seeded.paymentId}`;
    const res = await executeManualRefund(
      { tenantDb, provider, now: () => NOW },
      {
        tenantId: TENANT_ID,
        paymentId: seeded.paymentId,
        amountCents: 5_000n,
        reason: 'Estorno após repasse já liquidado',
        idempotencyKey: idemKey,
        actor: ownerActor,
      },
    );

    expect(res.payout_debt_created).toBe(true);
    expect(res.reversed_parts.length).toBeGreaterThan(0);

    const debtRows = await tenantDb
      .selectFrom('payments_payout_debt')
      .select(['id', 'payee_id', 'refund_id', 'amount_cents', 'remaining_cents'])
      .where('refund_id', '=', res.refund_id)
      .execute();
    expect(debtRows.length).toBeGreaterThan(0);
    expect(debtRows[0]!.payee_id).toBe(businessPayeeId);
    expect(BigInt(debtRows[0]!.amount_cents)).toBeGreaterThan(0n);
    expect(BigInt(debtRows[0]!.remaining_cents)).toBe(BigInt(debtRows[0]!.amount_cents));

    const debtJournals = await tenantDb
      .selectFrom('payments_journal')
      .select(['id'])
      .where('reference_id', '=', res.refund_id)
      .execute();
    const debtPostings = await tenantDb
      .selectFrom('payments_posting')
      .select(['account_code', 'payee_id', 'amount_cents'])
      .where(
        'journal_id',
        'in',
        debtJournals.map((j) => String(j.id)),
      )
      .execute();

    const payoutDebtPosting = debtPostings.find((p) => p.account_code === 'payee_payout_debt');
    expect(payoutDebtPosting).toBeDefined();
    expect(payoutDebtPosting!.payee_id).toBe(businessPayeeId);
    expect(BigInt(payoutDebtPosting!.amount_cents)).not.toBe(0n);

    // Replay reconstructs reversed_parts & payout_debt_created: true
    const replay = await executeManualRefund(
      { tenantDb, provider, now: () => NOW },
      {
        tenantId: TENANT_ID,
        paymentId: seeded.paymentId,
        amountCents: 5_000n,
        reason: 'Estorno após repasse já liquidado',
        idempotencyKey: idemKey,
        actor: ownerActor,
      },
    );
    expect(replay.already_refunded).toBe(true);
    expect(replay.payout_debt_created).toBe(true);
    expect(replay.reversed_parts).toEqual(res.reversed_parts);

    await assertLedgerBalanced();
  });

  it('falha no PSP grava refund failed + payments.refund.failed.v1 + auditoria :psp_failed e permite retry bem-sucedido com segunda auditoria', async () => {
    const provider = new FakePaymentProvider();
    const seeded = await seedApprovedPaymentWithSplit({
      grossCents: 8_000n,
      pspFeeCents: 200n,
      takeRateBps: 1000,
      splitPartStatusOverride: 'pending_payee',
    });

    const idemKey = `man_fail_retry:${seeded.paymentId}`;
    provider.setNextRefundBehavior('unavailable');

    await expect(
      executeManualRefund(
        { tenantDb, provider, now: () => NOW },
        {
          tenantId: TENANT_ID,
          paymentId: seeded.paymentId,
          amountCents: 3_000n,
          reason: 'Tentativa durante queda do PSP',
          idempotencyKey: idemKey,
          actor: ownerActor,
        },
      ),
    ).rejects.toThrow();

    const failedRefund = await tenantDb
      .selectFrom('payments_refund')
      .select(['id', 'state', 'psp_refund_ref'])
      .where('idempotency_key', '=', idemKey)
      .executeTakeFirstOrThrow();
    expect(failedRefund.state).toBe('failed');
    expect(failedRefund.psp_refund_ref).toBeNull();

    const outboxAfterFail = await tenantDb
      .selectFrom('payments_outbox')
      .select(['event_type', 'payload'])
      .execute();

    const failedEvt = outboxAfterFail.find((r) => {
      if (r.event_type !== 'payments.refund.failed.v1') return false;
      const p = parseJson(r.payload);
      return (p.data as Record<string, unknown>)?.refund_id === failedRefund.id;
    });
    expect(failedEvt).toBeDefined();

    const failedAuditRows = outboxAfterFail.filter((r) => {
      if (r.event_type !== 'audit.record.appended.v1') return false;
      const p = parseJson(r.payload);
      const rec = (p.data as Record<string, unknown>)?.record as Record<string, unknown> | undefined;
      return (rec?.target as Record<string, unknown> | undefined)?.id === failedRefund.id;
    });
    expect(failedAuditRows).toHaveLength(1);
    const failAuditRec = (parseJson(failedAuditRows[0]!.payload).data as Record<string, unknown>)
      .record as Record<string, unknown>;
    expect(failAuditRec.details).toEqual({ outcome: 'psp_failed' });

    // Retry with same idempotencyKey now succeeds and emits second audit record
    const retryRes = await executeManualRefund(
      { tenantDb, provider, now: () => NOW },
      {
        tenantId: TENANT_ID,
        paymentId: seeded.paymentId,
        amountCents: 3_000n,
        reason: 'Tentativa após recuperação do PSP',
        idempotencyKey: idemKey,
        actor: ownerActor,
      },
    );
    expect(retryRes.refund_id).toBe(failedRefund.id);
    expect(retryRes.state).toBe('settled');
    expect(retryRes.already_refunded).toBe(false);

    const outboxAfterRetry = await tenantDb
      .selectFrom('payments_outbox')
      .select(['event_type', 'payload'])
      .where('event_type', '=', 'audit.record.appended.v1')
      .execute();
    const auditForRefund = outboxAfterRetry.filter((r) => {
      const p = parseJson(r.payload);
      const rec = (p.data as Record<string, unknown>)?.record as Record<string, unknown> | undefined;
      return (rec?.target as Record<string, unknown> | undefined)?.id === failedRefund.id;
    });
    expect(auditForRefund).toHaveLength(2);

    await assertLedgerBalanced();
  });

  it('webhooks assíncronos refund.settled e refund.failed liquidam/falham estornos pending (manual com payout_debt e policy sem payout_debt) sem duplicar auditoria', async () => {
    const provider = new FakePaymentProvider();
    const app = Fastify();
    const onEvent = createPaymentWebhookEventHandler({
      tenantDb,
      provider,
      resolveTenantId: () => TENANT_ID,
    });
    registerWebhookRoutes(app, {
      provider,
      store: createKyselyWebhookStore(tenantDb),
      webhookSecret: () => WEBHOOK_SECRET,
      onEvent,
    });

    // 1. Pending manual refund -> refund.settled (creates payout_debt, no duplicate audit)
    const seededManual = await seedApprovedPaymentWithSplit({
      grossCents: 10_000n,
      pspFeeCents: 400n,
      takeRateBps: 1000, // business settled by default
    });
    provider.setNextRefundBehavior('pending');
    const pendingManual = await executeManualRefund(
      { tenantDb, provider, now: () => NOW },
      {
        tenantId: TENANT_ID,
        paymentId: seededManual.paymentId,
        amountCents: 5_000n,
        reason: 'Estorno manual assíncrono pendente',
        idempotencyKey: `man_pend:${seededManual.paymentId}`,
        actor: ownerActor,
      },
    );
    expect(pendingManual.state).toBe('pending');
    expect(pendingManual.reversed_parts).toEqual([]);

    const settleManualEvt = buildRefundWebhookEvent({
      id: `evt_ref_settle_man_${pendingManual.refund_id}`,
      type: 'refund.settled',
      occurredAt: new Date('2026-12-17T12:10:00.000Z'),
      payload: {
        pspRefundRef: pendingManual.psp_refund_ref,
        refundId: pendingManual.refund_id,
      },
    });
    const rManualSettle = await postSignedWebhook(app, settleManualEvt);
    expect(rManualSettle.statusCode, rManualSettle.body).toBe(200);

    const manualRow = await tenantDb
      .selectFrom('payments_refund')
      .select(['state'])
      .where('id', '=', pendingManual.refund_id)
      .executeTakeFirstOrThrow();
    expect(manualRow.state).toBe('settled');

    const manualPayRow = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', seededManual.paymentId)
      .executeTakeFirstOrThrow();
    expect(manualPayRow.state).toBe('partially_refunded');

    const manualDebts = await tenantDb
      .selectFrom('payments_payout_debt')
      .select(['id'])
      .where('refund_id', '=', pendingManual.refund_id)
      .execute();
    expect(manualDebts.length).toBeGreaterThan(0);

    const auditRowsManual = await tenantDb
      .selectFrom('payments_outbox')
      .select(['payload'])
      .where('event_type', '=', 'audit.record.appended.v1')
      .execute();
    const auditManualCount = auditRowsManual.filter((r) => {
      const p = parseJson(r.payload);
      const rec = (p.data as Record<string, unknown>)?.record as Record<string, unknown> | undefined;
      return (rec?.target as Record<string, unknown> | undefined)?.id === pendingManual.refund_id;
    }).length;
    expect(auditManualCount).toBe(1);

    // 2. Pending policy refund -> refund.settled (NO payout_debt)
    const seededPolicy = await seedApprovedPaymentWithSplit({
      grossCents: 6_000n,
      pspFeeCents: 200n,
      takeRateBps: 1000,
    });
    provider.setNextRefundBehavior('pending');
    const pendingPolicy = await executePolicyRefund(
      { tenantDb, provider },
      {
        tenantId: TENANT_ID,
        paymentId: seededPolicy.paymentId,
        refundGrossCents: 6_000n,
        origin: 'policy',
        idempotencyKey: `pol_pend:${seededPolicy.paymentId}`,
        reason: 'free_cancel',
        correlationId: randomUUID(),
        appointmentId: seededPolicy.appointmentId,
        occurredAt: NOW,
      },
    );
    expect(pendingPolicy.refundState).toBe('pending');

    const settlePolicyEvt = buildRefundWebhookEvent({
      id: `evt_ref_settle_pol_${pendingPolicy.refundId}`,
      type: 'refund.settled',
      occurredAt: new Date('2026-12-17T12:15:00.000Z'),
      payload: {
        psp_refund_ref: pendingPolicy.pspRefundRef,
        refund_id: pendingPolicy.refundId,
      },
    });
    const rPolicySettle = await postSignedWebhook(app, settlePolicyEvt);
    expect(rPolicySettle.statusCode, rPolicySettle.body).toBe(200);

    const policyPayRow = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', seededPolicy.paymentId)
      .executeTakeFirstOrThrow();
    expect(policyPayRow.state).toBe('refunded');

    const policyDebts = await tenantDb
      .selectFrom('payments_payout_debt')
      .select(['id'])
      .where('refund_id', '=', pendingPolicy.refundId)
      .execute();
    expect(policyDebts).toHaveLength(0);

    // 3. Pending manual refund -> refund.failed (marks failed, emits payments.refund.failed.v1, frees refundable balance)
    const seededFail = await seedApprovedPaymentWithSplit({
      grossCents: 5_000n,
      pspFeeCents: 100n,
      takeRateBps: 1000,
      splitPartStatusOverride: 'pending_payee',
    });
    provider.setNextRefundBehavior('pending');
    const pendingFail = await executeManualRefund(
      { tenantDb, provider, now: () => NOW },
      {
        tenantId: TENANT_ID,
        paymentId: seededFail.paymentId,
        amountCents: 5_000n,
        reason: 'Estorno que falhará assincronamente',
        idempotencyKey: `man_async_fail:${seededFail.paymentId}`,
        actor: ownerActor,
      },
    );
    expect(pendingFail.state).toBe('pending');

    const failEvt = buildRefundWebhookEvent({
      id: `evt_ref_fail_${pendingFail.refund_id}`,
      type: 'refund.failed',
      occurredAt: new Date('2026-12-17T12:20:00.000Z'),
      payload: {
        pspRefundRef: pendingFail.psp_refund_ref,
        refundId: pendingFail.refund_id,
        reason: 'bank_account_rejected',
      },
    });
    const rFail = await postSignedWebhook(app, failEvt);
    expect(rFail.statusCode, rFail.body).toBe(200);

    const failedRow = await tenantDb
      .selectFrom('payments_refund')
      .select(['state'])
      .where('id', '=', pendingFail.refund_id)
      .executeTakeFirstOrThrow();
    expect(failedRow.state).toBe('failed');

    const outboxFailed = await tenantDb
      .selectFrom('payments_outbox')
      .select(['payload'])
      .where('event_type', '=', 'payments.refund.failed.v1')
      .execute();
    expect(
      outboxFailed.some((o) => {
        const p = parseJson(o.payload);
        const d = p.data as Record<string, unknown>;
        return d?.refund_id === pendingFail.refund_id && d?.reason === 'bank_account_rejected';
      }),
    ).toBe(true);

    // Since pending failed, full 5000 is refundable again
    const retryFull = await executeManualRefund(
      { tenantDb, provider, now: () => NOW },
      {
        tenantId: TENANT_ID,
        paymentId: seededFail.paymentId,
        amountCents: 5_000n,
        reason: 'Novo estorno após falha assíncrona',
        idempotencyKey: `man_after_async_fail:${seededFail.paymentId}`,
        actor: ownerActor,
      },
    );
    expect(retryFull.state).toBe('settled');

    await assertLedgerBalanced();
    await app.close();
  });

  it('rejeita step-up expirado (> 300s -> 403), support_session (403) e casos off-platform/voided/zero-amount (422)', async () => {
    const provider = new FakePaymentProvider();
    const approved = await seedApprovedPaymentWithSplit({
      grossCents: 5_000n,
      pspFeeCents: 0n,
    });

    await expect(
      executeManualRefund(
        { tenantDb, provider, now: () => NOW },
        {
          tenantId: TENANT_ID,
          paymentId: approved.paymentId,
          amountCents: 1_000n,
          reason: 'Step-up expirado',
          idempotencyKey: `man_stale:${approved.paymentId}`,
          actor: { ...ownerActor, authTime: NOW_SEC - 301 },
        },
      ),
    ).rejects.toMatchObject({ status: 403, code: 'identity.step_up_required' });

    await expect(
      executeManualRefund(
        { tenantDb, provider, now: () => NOW },
        {
          tenantId: TENANT_ID,
          paymentId: approved.paymentId,
          amountCents: 1_000n,
          reason: 'Sessão de suporte bloqueada',
          idempotencyKey: `man_sup:${approved.paymentId}`,
          actor: { ...ownerActor, isSupportSession: true },
        },
      ),
    ).rejects.toMatchObject({ status: 403 });

    // On-site payment (off-platform) -> 422
    const onSite = await recordOnSitePayment(tenantDb, {
      tenantId: TENANT_ID,
      appointmentId: makeId('apt'),
      idempotencyKey: `onsite_noref_${randomUUID()}`,
      method: 'on_site_cash',
      amountCents: 7_500n,
      actor: ownerActor,
      now: NOW,
    });

    await expect(
      executeManualRefund(
        { tenantDb, provider, now: () => NOW },
        {
          tenantId: TENANT_ID,
          paymentId: onSite.payment_id,
          amountCents: 1_000n,
          reason: 'Pagamento local não estornável',
          idempotencyKey: `man_onsite:${onSite.payment_id}`,
          actor: ownerActor,
        },
      ),
    ).rejects.toMatchObject({ status: 422 });

    // Voided payment -> 422
    await voidOnSitePayment(tenantDb, {
      tenantId: TENANT_ID,
      paymentId: onSite.payment_id,
      actor: ownerActor,
      now: NOW,
    });

    await expect(
      executeManualRefund(
        { tenantDb, provider, now: () => NOW },
        {
          tenantId: TENANT_ID,
          paymentId: onSite.payment_id,
          amountCents: 1_000n,
          reason: 'Pagamento anulado não estornável',
          idempotencyKey: `man_voided:${onSite.payment_id}`,
          actor: ownerActor,
        },
      ),
    ).rejects.toMatchObject({ status: 422 });

    // Zero-amount payment -> 422
    const zeroPay = await seedApprovedPaymentWithSplit({
      grossCents: 0n,
      pspFeeCents: 0n,
    });
    await expect(
      executeManualRefund(
        { tenantDb, provider, now: () => NOW },
        {
          tenantId: TENANT_ID,
          paymentId: zeroPay.paymentId,
          amountCents: 100n,
          reason: 'Pagamento zerado não estornável',
          idempotencyKey: `man_zero:${zeroPay.paymentId}`,
          actor: ownerActor,
        },
      ),
    ).rejects.toMatchObject({ status: 422 });

    await assertLedgerBalanced();
  });

  it('chargeback lifecycle: gatherEvidence PII-free + onChargebackOpened + appointment_id + won restaura partially_refunded/approved + lost + out-of-order + idempotência + inválidos', async () => {
    const provider = new FakePaymentProvider();
    const openedNotifications: ChargebackOpenedNotification[] = [];
    const app = Fastify();
    const onEvent = createPaymentWebhookEventHandler({
      tenantDb,
      provider,
      resolveTenantId: () => TENANT_ID,
      gatherEvidence: async ({ appointmentId }) => ({
        checkin_at: '2026-12-15T14:00:00.000Z',
        checkout_at: '2026-12-15T15:00:00.000Z',
        policy_accepted_at: '2026-12-14T10:00:00.000Z',
        notification_refs: ['ntf_chk_001', 'ntf_rem_002'],
        name: 'Maria PII Deve Sumir',
        holder_name: 'Maria PII',
        phone: '+5511999999999',
        email: 'maria@exemplo.test',
        cpf: '12345678900',
        nested: {
          appointment_ref: appointmentId,
          cardNumber: '4111111111114242',
          bank_account: '001-1234',
        },
      }),
      onChargebackOpened: (info) => {
        openedNotifications.push(info);
      },
    });
    registerWebhookRoutes(app, {
      provider,
      store: createKyselyWebhookStore(tenantDb),
      webhookSecret: () => WEBHOOK_SECRET,
      onEvent,
    });

    // Case A: chargeback.opened -> duplicate ref idempotency -> chargeback.won (no refunds -> approved)
    const payA = await seedApprovedPaymentWithSplit({
      grossCents: 12_000n,
      pspFeeCents: 400n,
      takeRateBps: 1000,
    });

    const dueAtIso = '2026-12-24T23:59:59.000Z';
    const rOpenA = await postSignedWebhook(app, {
      id: `evt_cb_open_${payA.paymentId}`,
      type: 'chargeback.opened',
      occurredAt: '2026-12-17T13:00:00.000Z',
      payload: {
        pspPaymentRef: payA.pspPaymentRef,
        pspChargebackRef: 'psp_cb_won_1',
        amountCents: 12_000,
        reasonCode: 'product_not_received',
        dueAt: dueAtIso,
        evidence: {
          cvv: '999',
          document: '99988877766',
          extra_ref: 'ev_extra_1',
        },
      },
    });
    expect(rOpenA.statusCode, rOpenA.body).toBe(200);

    // onChargebackOpened hook invoked
    const notifA = openedNotifications.find((n) => n.paymentId === payA.paymentId);
    expect(notifA).toBeDefined();
    expect(notifA!.appointmentId).toBe(payA.appointmentId);
    expect(notifA!.amountCents).toBe(12_000n);
    expect(notifA!.reasonCode).toBe('product_not_received');

    const cbARowOpen = await tenantDb
      .selectFrom('payments_chargeback')
      .select(['id', 'state', 'psp_chargeback_ref', 'reason_code', 'due_at', 'evidence'])
      .where('payment_id', '=', payA.paymentId)
      .executeTakeFirstOrThrow();
    expect(cbARowOpen.state).toBe('opened');
    expect(cbARowOpen.psp_chargeback_ref).toBe('psp_cb_won_1');
    expect(cbARowOpen.reason_code).toBe('product_not_received');
    expect(new Date(cbARowOpen.due_at).toISOString()).toBe(dueAtIso);

    // PII keys stripped recursively from stored evidence while keeping safe keys + appointment_id
    const parsedEv = parseJson(cbARowOpen.evidence);
    expect(parsedEv.appointment_id).toBe(payA.appointmentId);
    expect(parsedEv.checkin_at).toBe('2026-12-15T14:00:00.000Z');
    expect(parsedEv.extra_ref).toBe('ev_extra_1');
    const serializedEv = JSON.stringify(parsedEv);
    for (const forbidden of [
      'Maria PII',
      '11999999999',
      'maria@exemplo.test',
      '12345678900',
      '4111111111114242',
      '"cvv"',
      '"document"',
      '"bank_account"',
      '"holder_name"',
      '"name"',
      '"phone"',
      '"email"',
      '"cpf"',
      '"cardNumber"',
    ]) {
      expect(serializedEv).not.toContain(forbidden);
    }
    expect((parsedEv.nested as Record<string, unknown>).appointment_ref).toBe(payA.appointmentId);

    // Duplicate psp_chargeback_ref with new pspEventId is idempotent
    const rDupCbRef = await postSignedWebhook(app, {
      id: `evt_cb_open_dup_${payA.paymentId}`,
      type: 'chargeback.opened',
      occurredAt: '2026-12-17T13:05:00.000Z',
      payload: {
        pspPaymentRef: payA.pspPaymentRef,
        pspChargebackRef: 'psp_cb_won_1',
        amountCents: 12_000,
      },
    });
    expect(rDupCbRef.statusCode).toBe(200);
    const cbCountA = await tenantDb
      .selectFrom('payments_chargeback')
      .select(['id'])
      .where('psp_chargeback_ref', '=', 'psp_cb_won_1')
      .execute();
    expect(cbCountA).toHaveLength(1);

    // payments.chargeback.opened.v1 includes appointment_id
    const outboxOpened = await tenantDb
      .selectFrom('payments_outbox')
      .select(['event_type', 'exchange', 'payload'])
      .where('event_type', '=', 'payments.chargeback.opened.v1')
      .execute();
    expect(
      outboxOpened.some((o) => {
        const d = parseJson(o.payload).data as Record<string, unknown>;
        return d?.payment_id === payA.paymentId && d?.appointment_id === payA.appointmentId;
      }),
    ).toBe(true);

    // Snapshot postings before chargeback.won to assert strict immutability (append-only)
    const snapshotPostingsBeforeWon = await tenantDb
      .selectFrom('payments_posting')
      .select(['id', 'journal_id', 'account_code', 'amount_cents'])
      .orderBy('id', 'asc')
      .execute();

    const rWonA = await postSignedWebhook(app, {
      id: `evt_cb_won_${payA.paymentId}`,
      type: 'chargeback.won',
      occurredAt: '2026-12-18T14:00:00.000Z',
      payload: {
        pspPaymentRef: payA.pspPaymentRef,
        pspChargebackRef: 'psp_cb_won_1',
      },
    });
    expect(rWonA.statusCode, rWonA.body).toBe(200);

    const payARowWon = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', payA.paymentId)
      .executeTakeFirstOrThrow();
    expect(payARowWon.state).toBe('approved');

    const postingsAfterWon = await tenantDb
      .selectFrom('payments_posting')
      .select(['id', 'journal_id', 'account_code', 'amount_cents'])
      .where(
        'id',
        'in',
        snapshotPostingsBeforeWon.map((p) => String(p.id)),
      )
      .orderBy('id', 'asc')
      .execute();
    expect(postingsAfterWon).toEqual(snapshotPostingsBeforeWon);

    // Case B: chargeback.won restores 'partially_refunded' when settled refund exists
    const payPartial = await seedApprovedPaymentWithSplit({
      grossCents: 10_000n,
      pspFeeCents: 300n,
      takeRateBps: 1000,
      splitPartStatusOverride: 'pending_payee',
    });
    await executeManualRefund(
      { tenantDb, provider, now: () => NOW },
      {
        tenantId: TENANT_ID,
        paymentId: payPartial.paymentId,
        amountCents: 2_000n,
        reason: 'Estorno parcial prévio ao chargeback',
        idempotencyKey: `man_before_cb:${payPartial.paymentId}`,
        actor: ownerActor,
      },
    );
    await postSignedWebhook(app, {
      id: `evt_cb_open_part_${payPartial.paymentId}`,
      type: 'chargeback.opened',
      occurredAt: '2026-12-17T14:00:00.000Z',
      payload: {
        pspPaymentRef: payPartial.pspPaymentRef,
        pspChargebackRef: 'psp_cb_partial_won',
        amountCents: 8_000,
        reasonCode: 'general',
      },
    });
    await postSignedWebhook(app, {
      id: `evt_cb_won_part_${payPartial.paymentId}`,
      type: 'chargeback.won',
      occurredAt: '2026-12-18T14:30:00.000Z',
      payload: {
        pspPaymentRef: payPartial.pspPaymentRef,
        pspChargebackRef: 'psp_cb_partial_won',
      },
    });
    const payPartialAfterWon = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', payPartial.paymentId)
      .executeTakeFirstOrThrow();
    expect(payPartialAfterWon.state).toBe('partially_refunded');

    // Case C: out-of-order chargeback.won before opened throws OutOfOrderWebhookError and is NOT marked processed
    const payOop = await seedApprovedPaymentWithSplit({
      grossCents: 7_000n,
      pspFeeCents: 200n,
      takeRateBps: 1000,
    });
    const oopWonEvtId = `evt_cb_won_oop_${payOop.paymentId}`;
    const oopWonBody = {
      id: oopWonEvtId,
      type: 'chargeback.won',
      occurredAt: '2026-12-18T15:00:00.000Z',
      payload: {
        pspPaymentRef: payOop.pspPaymentRef,
        pspChargebackRef: 'psp_cb_oop_1',
      },
    };
    const rOop = await postSignedWebhook(app, oopWonBody);
    expect(rOop.statusCode).toBe(500);

    await expect(
      onEvent({
        pspEventId: `${oopWonEvtId}_direct`,
        type: 'chargeback.won',
        occurredAt: new Date('2026-12-18T15:00:00.000Z'),
        payload: {
          pspPaymentRef: payOop.pspPaymentRef,
          pspChargebackRef: 'psp_cb_oop_1',
        },
      }),
    ).rejects.toBeInstanceOf(OutOfOrderWebhookError);

    const processedCheck = await tenantDb
      .selectFrom('payments_psp_event')
      .select(['psp_event_id'])
      .where('psp_event_id', '=', oopWonEvtId)
      .executeTakeFirst();
    expect(processedCheck).toBeUndefined();

    // Once opened arrives, replaying the exact same oopWonEvtId succeeds!
    const rOopOpen = await postSignedWebhook(app, {
      id: `evt_cb_open_oop_${payOop.paymentId}`,
      type: 'chargeback.opened',
      occurredAt: '2026-12-17T15:00:00.000Z',
      payload: {
        pspPaymentRef: payOop.pspPaymentRef,
        pspChargebackRef: 'psp_cb_oop_1',
        amountCents: 7_000,
      },
    });
    expect(rOopOpen.statusCode).toBe(200);
    const rOopWonRetry = await postSignedWebhook(app, oopWonBody);
    expect(rOopWonRetry.statusCode, rOopWonRetry.body).toBe(200);

    // Case D: chargeback.lost retains 'charged_back'
    const payB = await seedApprovedPaymentWithSplit({
      grossCents: 9_000n,
      pspFeeCents: 300n,
      takeRateBps: 1000,
    });
    await postSignedWebhook(app, {
      id: `evt_cb_open_${payB.paymentId}`,
      type: 'chargeback.opened',
      occurredAt: '2026-12-17T15:00:00.000Z',
      payload: {
        pspPaymentRef: payB.pspPaymentRef,
        pspChargebackRef: 'psp_cb_lost_1',
        amountCents: 9_000,
        reasonCode: 'fraudulent',
        dueAt: dueAtIso,
      },
    });
    const rLostB = await postSignedWebhook(app, {
      id: `evt_cb_lost_${payB.paymentId}`,
      type: 'chargeback.lost',
      occurredAt: '2026-12-18T16:00:00.000Z',
      payload: {
        pspPaymentRef: payB.pspPaymentRef,
        pspChargebackRef: 'psp_cb_lost_1',
      },
    });
    expect(rLostB.statusCode, rLostB.body).toBe(200);
    const payBRowLost = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', payB.paymentId)
      .executeTakeFirstOrThrow();
    expect(payBRowLost.state).toBe('charged_back');

    // Case E: invalid chargebacks (on_site, voided, zero-amount, > payment.amount_cents) ignored
    const onSiteCb = await recordOnSitePayment(tenantDb, {
      tenantId: TENANT_ID,
      appointmentId: makeId('apt'),
      idempotencyKey: `onsite_cb_${randomUUID()}`,
      method: 'on_site_cash',
      amountCents: 4_000n,
      actor: ownerActor,
      now: NOW,
    });
    const resOnSiteCb = await handleChargebackWebhookEvent(
      { tenantDb },
      {
        tenantId: TENANT_ID,
        eventType: 'chargeback.opened',
        occurredAt: new Date('2026-12-17T17:00:00.000Z'),
        correlationId: randomUUID(),
        payload: { paymentId: onSiteCb.payment_id, pspChargebackRef: 'psp_cb_onsite', amountCents: 4_000 },
      },
    );
    expect(resOnSiteCb.outcome).toBe('ignored_invalid');

    const zeroCb = await seedApprovedPaymentWithSplit({ grossCents: 0n, pspFeeCents: 0n });
    const resZeroCb = await handleChargebackWebhookEvent(
      { tenantDb },
      {
        tenantId: TENANT_ID,
        eventType: 'chargeback.opened',
        occurredAt: new Date('2026-12-17T17:00:00.000Z'),
        correlationId: randomUUID(),
        payload: { pspPaymentRef: zeroCb.pspPaymentRef, pspChargebackRef: 'psp_cb_zero', amountCents: 100 },
      },
    );
    expect(resZeroCb.outcome).toBe('ignored_invalid');

    const overCbPay = await seedApprovedPaymentWithSplit({ grossCents: 3_000n, pspFeeCents: 100n });
    const resOverCb = await handleChargebackWebhookEvent(
      { tenantDb },
      {
        tenantId: TENANT_ID,
        eventType: 'chargeback.opened',
        occurredAt: new Date('2026-12-17T17:00:00.000Z'),
        correlationId: randomUUID(),
        payload: {
          pspPaymentRef: overCbPay.pspPaymentRef,
          pspChargebackRef: 'psp_cb_over',
          amountCents: 3_001,
        },
      },
    );
    expect(resOverCb.outcome).toBe('ignored_invalid');

    // listChargebacks filters by state cleanly
    const listedWon = await listChargebacks(tenantDb, { state: 'won' });
    expect(listedWon.some((c) => c.payment_id === payA.paymentId)).toBe(true);
    expect(listedWon.every((c) => c.state === 'won')).toBe(true);

    await assertLedgerBalanced();
    await app.close();
  });
});

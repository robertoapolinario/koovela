import { createHmac, randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { FakePaymentProvider } from '@koovela/platform-payments';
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
import { listChargebacks } from '../chargebacks/chargebacks.ts';
import { createPaymentWebhookEventHandler, registerWebhookRoutes } from '../http/webhooks.ts';
import { recordOnSitePayment, voidOnSitePayment } from '../on-site/on-site.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { buildAndPersistSplit } from '../split/build.ts';
import { createKyselyWebhookStore } from '../webhooks/kysely-stores.ts';
import { executeManualRefund } from './manual.ts';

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
}): Promise<{ paymentId: string; pspPaymentRef: string; splitId: string | null }> {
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
    return { paymentId, pspPaymentRef, splitId: null };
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

  return { paymentId, pspPaymentRef, splitId: splitRes.splitId };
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
    readonly payload: Record<string, unknown>;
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
  it('estorno manual parcial reverte split proporcionalmente, audita, emite outbox, impede exceder reembolsável e fecha 100% telescopicamente', async () => {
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
    expect(step1.reversed_parts.length).toBeGreaterThan(0);

    // Persisted refund row records origin='manual', actor_id and reason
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

    // Outbox has payments.refund.succeeded.v1 on payments.events AND financial audit record on audit.records
    const outboxRows = await tenantDb
      .selectFrom('payments_outbox')
      .select(['event_type', 'exchange', 'payload'])
      .execute();

    const refundOutbox = outboxRows.find((r) => {
      if (r.event_type !== 'payments.refund.succeeded.v1') return false;
      const p = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
      return p.data?.refund_id === step1.refund_id;
    });
    expect(refundOutbox).toBeDefined();
    expect(refundOutbox!.exchange).toBe('payments.events');

    const auditOutbox = outboxRows.find((r) => {
      if (r.event_type !== 'audit.record.appended.v1') return false;
      const p = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
      return p.data?.record?.target?.id === step1.refund_id;
    });
    expect(auditOutbox).toBeDefined();
    expect(auditOutbox!.exchange).toBe('audit.records');
    const auditPayload =
      typeof auditOutbox!.payload === 'string' ? JSON.parse(auditOutbox!.payload) : auditOutbox!.payload;
    expect(auditPayload.data.record.category).toBe('financial');
    expect(auditPayload.data.record.action).toBe('payments.refund.manual');
    expect(auditPayload.data.record.actor.id).toBe(ownerActor.id);

    // Idempotent replay does not call PSP again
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
    expect(refundSpy).toHaveBeenCalledTimes(1);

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

  it('REQ-PAG-053: quando parte do split já foi repassada/liquidada ao recebedor, grava payments_payout_debt e lançamento payee_payout_debt balanceado', async () => {
    const provider = new FakePaymentProvider();
    // buildAndPersistSplit persists business part with status='settled' and payee_id=businessPayeeId
    const seeded = await seedApprovedPaymentWithSplit({
      grossCents: 10_000n,
      pspFeeCents: 400n,
      takeRateBps: 1000, // net=9600: koovela_take=1000, business=8600 (settled)
    });

    const res = await executeManualRefund(
      { tenantDb, provider, now: () => NOW },
      {
        tenantId: TENANT_ID,
        paymentId: seeded.paymentId,
        amountCents: 5_000n,
        reason: 'Estorno após repasse já liquidado',
        idempotencyKey: `man_debt:${seeded.paymentId}`,
        actor: ownerActor,
      },
    );

    expect(res.payout_debt_created).toBe(true);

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

    await assertLedgerBalanced();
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

  it('chargeback lifecycle via webhook: opened (due_at + evidence + reserve), won (append-only, retorna approved) e lost (permanece charged_back)', async () => {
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

    // Case A: chargeback.opened -> chargeback.won
    const payA = await seedApprovedPaymentWithSplit({
      grossCents: 12_000n,
      pspFeeCents: 400n,
      takeRateBps: 1000,
    });

    const dueAtIso = '2026-12-24T23:59:59.000Z';
    const evidence = {
      checkin_at: '2026-12-15T14:00:00.000Z',
      checkout_at: '2026-12-15T15:00:00.000Z',
      policy_accepted_at: '2026-12-14T10:00:00.000Z',
      notification_refs: ['ntf_chk_001', 'ntf_rem_002'],
    };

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
        evidence,
      },
    });
    expect(rOpenA.statusCode, rOpenA.body).toBe(200);

    const payARowOpen = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', payA.paymentId)
      .executeTakeFirstOrThrow();
    expect(payARowOpen.state).toBe('charged_back');

    const cbARowOpen = await tenantDb
      .selectFrom('payments_chargeback')
      .select(['id', 'state', 'psp_chargeback_ref', 'reason_code', 'due_at', 'evidence'])
      .where('payment_id', '=', payA.paymentId)
      .executeTakeFirstOrThrow();
    expect(cbARowOpen.state).toBe('opened');
    expect(cbARowOpen.psp_chargeback_ref).toBe('psp_cb_won_1');
    expect(cbARowOpen.reason_code).toBe('product_not_received');
    expect(new Date(cbARowOpen.due_at).toISOString()).toBe(dueAtIso);
    const parsedEv =
      typeof cbARowOpen.evidence === 'string' ? JSON.parse(cbARowOpen.evidence) : cbARowOpen.evidence;
    expect(parsedEv).toEqual(evidence);

    const openJournal = await tenantDb
      .selectFrom('payments_journal')
      .select(['id', 'kind'])
      .where('reference_id', 'in', [String(cbARowOpen.id), payA.paymentId])
      .where('kind', '=', 'chargeback_opened')
      .executeTakeFirstOrThrow();
    const openPostings = await tenantDb
      .selectFrom('payments_posting')
      .select(['id', 'account_code', 'amount_cents'])
      .where('journal_id', '=', openJournal.id)
      .execute();
    expect(openPostings.some((p) => p.account_code === 'chargeback_reserve')).toBe(true);
    expect(openPostings.reduce((acc, p) => acc + BigInt(p.amount_cents), 0n)).toBe(0n);

    const outboxOpened = await tenantDb
      .selectFrom('payments_outbox')
      .select(['event_type', 'exchange', 'payload'])
      .where('event_type', '=', 'payments.chargeback.opened.v1')
      .execute();
    expect(
      outboxOpened.some((o) => {
        const p = typeof o.payload === 'string' ? JSON.parse(o.payload) : o.payload;
        return p.data?.payment_id === payA.paymentId;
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

    const cbARowWon = await tenantDb
      .selectFrom('payments_chargeback')
      .select(['state'])
      .where('id', '=', cbARowOpen.id)
      .executeTakeFirstOrThrow();
    expect(cbARowWon.state).toBe('won');

    const payARowWon = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', payA.paymentId)
      .executeTakeFirstOrThrow();
    expect(payARowWon.state).toBe('approved');

    const wonJournal = await tenantDb
      .selectFrom('payments_journal')
      .select(['id', 'kind'])
      .where('reference_id', 'in', [String(cbARowOpen.id), payA.paymentId])
      .where('kind', '=', 'chargeback_won')
      .executeTakeFirstOrThrow();
    expect(wonJournal.kind).toBe('chargeback_won');

    // Prior postings were NOT modified or deleted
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

    const outboxWon = await tenantDb
      .selectFrom('payments_outbox')
      .select(['event_type', 'payload'])
      .where('event_type', '=', 'payments.chargeback.won.v1')
      .execute();
    expect(
      outboxWon.some((o) => {
        const p = typeof o.payload === 'string' ? JSON.parse(o.payload) : o.payload;
        return p.data?.payment_id === payA.paymentId;
      }),
    ).toBe(true);

    // listChargebacks returns rows including evidence & due_at
    const listed = await listChargebacks(tenantDb, {});
    const listedA = listed.find((c) => c.payment_id === payA.paymentId);
    expect(listedA).toBeDefined();
    expect(listedA!.state).toBe('won');
    expect(new Date(listedA!.due_at as string | Date).toISOString()).toBe(dueAtIso);
    expect(listedA!.evidence).toEqual(evidence);

    // Case B: chargeback.opened -> chargeback.lost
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
        evidence,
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

    const cbBRowLost = await tenantDb
      .selectFrom('payments_chargeback')
      .select(['id', 'state'])
      .where('payment_id', '=', payB.paymentId)
      .executeTakeFirstOrThrow();
    expect(cbBRowLost.state).toBe('lost');

    const payBRowLost = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', payB.paymentId)
      .executeTakeFirstOrThrow();
    expect(payBRowLost.state).toBe('charged_back');

    const lostJournal = await tenantDb
      .selectFrom('payments_journal')
      .select(['id', 'kind'])
      .where('reference_id', 'in', [String(cbBRowLost.id), payB.paymentId])
      .where('kind', '=', 'chargeback_lost')
      .executeTakeFirstOrThrow();
    expect(lostJournal.kind).toBe('chargeback_lost');

    const outboxLost = await tenantDb
      .selectFrom('payments_outbox')
      .select(['event_type', 'payload'])
      .where('event_type', '=', 'payments.chargeback.lost.v1')
      .execute();
    expect(
      outboxLost.some((o) => {
        const p = typeof o.payload === 'string' ? JSON.parse(o.payload) : o.payload;
        return p.data?.payment_id === payB.paymentId;
      }),
    ).toBe(true);

    await assertLedgerBalanced();
    await app.close();
  });
});

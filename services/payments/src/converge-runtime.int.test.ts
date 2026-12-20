import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { ServerFlags } from '@koovela/platform-flags';
import { money } from '@koovela/platform-money';
import { FakePaymentProvider } from '@koovela/platform-payments';
import {
  ACTOR_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
  TENANT_HEADER,
} from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import Fastify from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as up0001 } from '../migrations/0001_tenant.ts';
import { up as up0002 } from '../migrations/0002_saved_card.ts';
import { up as up0003 } from '../migrations/0003_platform.ts';
import { up as up0004 } from '../migrations/0004_outbox_columns.ts';
import { up as up0005 } from '../migrations/0005_relax_split_part_checks.ts';
import { up as up0006 } from '../migrations/0006_checkout_tenant.ts';
import { up as up0007 } from '../migrations/0007_saved_cards_and_attempts.ts';
import { up as up0008 } from '../migrations/0008_relax_checkout_checks.ts';
import { up as up0009 } from '../migrations/0009_on_site_and_payment_requests.ts';
import { up as up0010 } from '../migrations/0010_us6_refunds_chargebacks.ts';
import { up as up0011 } from '../migrations/0011_drop_unused_balance_tables.ts';
import { up as up0012 } from '../migrations/0012_balance_ledger.ts';
import { up as up0013 } from '../migrations/0013_saved_card_consumer_ref.ts';
import { up as up0014 } from '../migrations/0014_payment_appointment_ref.ts';
import { up as up0015 } from '../migrations/0015_payment_branch.ts';
import { up as up0016 } from '../migrations/0016_reconciliation_issue_details.ts';
import { up as up0017 } from '../migrations/0017_payee_owner_id.ts';
import { up as up0018 } from '../migrations/0018_payment_split_context.ts';
import { up as up0019 } from '../migrations/0019_package_purchase.ts';
import { up as up0020 } from '../migrations/0020_converge_expand.ts';
import { handleChargebackWebhookEvent } from './chargebacks/chargebacks.ts';
import { saveCard } from './checkout/cards.ts';
import { payAppointment } from './checkout/checkout.ts';
import { handlePaymentApproved } from './checkout/on-approved.ts';
import { createPaymentRequest } from './checkout/payment-request.ts';
import { reconcileUnknownPayments } from './checkout/unknown-state.ts';
import { monthlyMetrics } from './finance/metrics.ts';
import { financeSummary } from './finance/summary.ts';
import { createPaymentWebhookEventHandler } from './http/webhooks.ts';
import { paymentsPlugin } from './index.ts';
import { buildJournalEntry } from './ledger/journal.ts';
import { persistJournalEntry } from './ledger/persist.ts';
import { recordOnSitePayment, voidOnSitePayment } from './on-site/on-site.ts';
import { isPayeeEnvelope, openPayeeField } from './payees/crypto.ts';
import {
  applyPayeeWebhookState,
  changeBankAccount,
  isOnlinePaymentAllowed,
  registerPayee,
} from './payees/payees.ts';
import { generateReconciliationId } from './reconciliation/run.ts';
import { executeManualRefund } from './refunds/manual.ts';
import { buildAndPersistSplit } from './split/build.ts';
import { buildComboStepSplit } from './split/combo-steps.ts';
import { savedCardsAnonymizeJob } from './workers.ts';

const TENANT_ID = '01900000-0000-7000-8000-0000000000e1';
const GW = 'gw-converge-runtime';
const PII_DIGIT_RE = /\d[\d .()-]{9,}\d/;

const ownerActor = {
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

beforeAll(async () => {
  mysql = await startMysql();
  const conn = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = openMigrationDb(conn);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_conv_rt_tenant').execute(root);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_conv_rt_platform').execute(root);
  await root.destroy();

  tenantDb = openMigrationDb(conn, 'test_conv_rt_tenant', 5) as never;
  for (const up of [
    up0001,
    up0004,
    up0005,
    up0006,
    up0008,
    up0009,
    up0010,
    up0011,
    up0012,
    up0014,
    up0015,
    up0016,
    up0017,
    up0018,
    up0019,
    up0020,
  ]) {
    await up(tenantDb);
  }

  platformDb = openMigrationDb(conn, 'test_conv_rt_platform', 5) as never;
  for (const up of [up0002, up0003, up0007, up0013]) {
    await up(platformDb);
  }
  const segId = (prefix: string): string => {
    const hex = randomUUID().replace(/-/g, '');
    return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
  };
  await platformDb
    .insertInto('payments_fee_config_version')
    .values({
      id: segId('fcv'),
      take_rate_bps: 500,
      booking_fee_cents: 100,
      idle_fee_bps: 0,
      valid_from: new Date('2026-01-01T00:00:00.000Z'),
      approved_by_first: segId('adm'),
      approved_by_second: segId('adm'),
    })
    .execute();
}, 120_000);

afterAll(async () => {
  await tenantDb?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

function authHeaders(opts: {
  kind: 'staff' | 'consumer' | 'support';
  subjectId: string;
  roles: string;
  authTime?: number;
  supportSessionId?: string;
}) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW,
    [TENANT_HEADER]: TENANT_ID,
    [ROLES_HEADER]: opts.roles,
    [ACTOR_HEADER]: encodeActor({
      kind: opts.kind,
      subject_id: opts.subjectId,
      tenant_id: TENANT_ID,
      auth_time: opts.authTime ?? Math.floor(Date.now() / 1000),
      session_id: randomUUID(),
      ...(opts.supportSessionId ? { support_session_id: opts.supportSessionId } : {}),
    }),
  };
}

describe('convergência runtime 3A da spec 012', () => {
  it('(a) generateReconciliationId gera 10.000 IDs de 26 chars sem colidir com regex de PII', () => {
    for (let i = 0; i < 10_000; i += 1) {
      const id = generateReconciliationId(i % 2 === 0 ? 'rcn' : 'ris');
      expect(id).toHaveLength(26);
      expect(PII_DIGIT_RE.test(id)).toBe(false);
    }
  });

  it('(b)+(c) payees usa envelope @koovela/platform-crypto, preserva conta antiga até webhook e libera online com payouts_held', async () => {
    const provider = new FakePaymentProvider();
    const businessId = randomUUID();
    const reg = await registerPayee(tenantDb, provider, {
      tenantId: TENANT_ID,
      level: 'business',
      ownerRef: businessId,
      holderKind: 'pj',
      holderName: 'Salão Envelope LTDA',
      holderDocument: '12345678000199',
      bankAccount: { bank_code: '001', branch: '0001', account: '11111', type: 'checking' },
      actor: ownerActor,
    });

    const row = await tenantDb
      .selectFrom('payments_payee')
      .select(['holder_document', 'bank_account', 'pending_bank_account'])
      .where('id', '=', reg.payee_id)
      .executeTakeFirstOrThrow();

    expect(isPayeeEnvelope(row.holder_document)).toBe(true);
    expect(isPayeeEnvelope(row.bank_account)).toBe(true);
    expect(openPayeeField(row.holder_document, 'payments_payee.holder_document')).toBe('12345678000199');
    expect(JSON.parse(openPayeeField(row.bank_account, 'payments_payee.bank_account')).account).toBe('11111');
    // Wrong AAD must throw (AES-GCM authentication).
    expect(() => openPayeeField(row.holder_document, 'payments_payee.bank_account')).toThrow();

    // Activate, then change bank account -> old bank_account preserved until webhook active.
    await applyPayeeWebhookState(tenantDb, {
      tenantId: TENANT_ID,
      pspRecipientRef: reg.psp_recipient_ref,
      state: 'active',
      correlationId: randomUUID(),
    });
    await changeBankAccount(tenantDb, {
      tenantId: TENANT_ID,
      payeeId: reg.payee_id,
      bankAccount: { bank_code: '341', branch: '0002', account: '22222', type: 'checking' },
      reauthenticated: true,
      actor: ownerActor,
    });
    const pendingRow = await tenantDb
      .selectFrom('payments_payee')
      .select(['bank_account', 'pending_bank_account', 'state'])
      .where('id', '=', reg.payee_id)
      .executeTakeFirstOrThrow();
    expect(pendingRow.state).toBe('under_review');
    expect(JSON.parse(openPayeeField(pendingRow.bank_account, 'payments_payee.bank_account')).account).toBe('11111');
    expect(JSON.parse(openPayeeField(pendingRow.pending_bank_account, 'payments_payee.pending_bank_account')).account).toBe('22222');

    // Webhook active promotes pending_bank_account -> bank_account and clears pending.
    await applyPayeeWebhookState(tenantDb, {
      tenantId: TENANT_ID,
      pspRecipientRef: reg.psp_recipient_ref,
      state: 'active',
      correlationId: randomUUID(),
    });
    const promoted = await tenantDb
      .selectFrom('payments_payee')
      .select(['bank_account', 'pending_bank_account'])
      .where('id', '=', reg.payee_id)
      .executeTakeFirstOrThrow();
    expect(promoted.pending_bank_account).toBeNull();
    expect(JSON.parse(openPayeeField(promoted.bank_account, 'payments_payee.bank_account')).account).toBe('22222');

    // Verify audit category === 'financial'.
    const audits = await tenantDb
      .selectFrom('payments_outbox')
      .select(['payload'])
      .where('event_type', '=', 'audit.record.appended.v1')
      .execute();
    const regAudit = audits
      .map((a) => (typeof a.payload === 'string' ? JSON.parse(a.payload) : a.payload))
      .find((p) => p.data?.record?.target?.id === reg.payee_id);
    expect(regAudit?.data?.record?.category).toBe('financial');

    // Set payouts_held -> online payments MUST remain allowed (T067).
    await tenantDb
      .updateTable('payments_payee')
      .set({ state: 'payouts_held' })
      .where('id', '=', reg.payee_id)
      .execute();
    expect(await isOnlinePaymentAllowed(tenantDb, businessId)).toBe(true);
    const heldPay = await payAppointment(
      { tenantDb, platformDb, provider },
      {
        tenantId: TENANT_ID,
        appointmentId: randomUUID(),
        businessId,
        consumerId: randomUUID(),
        idempotencyKey: `idem_held_${randomUUID()}`,
        amountCents: 5_000n,
        method: 'pix',
        correlationId: randomUUID(),
      },
    );
    expect(heldPay.state).toBe('pending');
  });

  it('(d) webhook active libera splits pending_professional com professional_id UUID 36 chars e grava metadados de etapa', async () => {
    const provider = new FakePaymentProvider();
    const proUuid = randomUUID(); // 36 chars (does NOT fit in payee_id CHAR(26))
    const bizPayeeId = `pay_${randomUUID().replace(/-/g, '').slice(0, 6)}_${randomUUID().replace(/-/g, '').slice(0, 7)}_0000001`;
    const paymentId = `pay_${randomUUID().replace(/-/g, '').slice(0, 6)}_${randomUUID().replace(/-/g, '').slice(0, 7)}_0000002`;

    const split = await tenantDb.transaction().execute((trx) =>
      buildComboStepSplit(trx, {
        paymentId,
        grossCents: money(10_000n),
        pspFeeCents: money(200n),
        feeConfigVersionId: `fcv_${randomUUID().replace(/-/g, '').slice(0, 6)}_0000001_0000001`,
        takeRateBps: 500,
        bookingFeeCents: money(100n),
        businessPayeeId: bizPayeeId,
        steps: [
          {
            stepIndex: 0,
            servicePriceCents: money(10_000n),
            discountShareCents: money(0n),
            professionalId: proUuid,
            professionalHasActivePayee: false,
            commissionCents: money(3_000n),
            commissionRuleVersionId: '01900000-0000-7000-8000-000000000999',
          },
        ],
      }),
    );

    const proPart = split.parts.find((p) => p.party === 'professional')!;
    const dbPartBefore = await tenantDb
      .selectFrom('payments_split_part')
      .select(['status', 'payee_id', 'professional_id', 'step_index', 'commission_rule_version_id'])
      .where('id', '=', proPart.id)
      .executeTakeFirstOrThrow();
    expect(dbPartBefore.status).toBe('pending_professional');
    expect(dbPartBefore.payee_id).toBeNull();
    expect(dbPartBefore.professional_id).toBe(proUuid);
    expect(dbPartBefore.step_index).toBe(0);
    expect(dbPartBefore.commission_rule_version_id).toBe('01900000-0000-7000-8000-000000000999');

    const proPayee = await registerPayee(tenantDb, provider, {
      tenantId: TENANT_ID,
      level: 'professional',
      ownerRef: proUuid,
      holderKind: 'pf',
      holderName: 'Colaborador UUID',
      holderDocument: '12345678901',
      bankAccount: { bank_code: '001', branch: '0001', account: '54321', type: 'checking' },
      actor: { ...ownerActor, id: proUuid, profile: 'professional' },
    });

    const whHandler = createPaymentWebhookEventHandler({
      tenantDb,
      provider,
      resolveTenantId: () => TENANT_ID,
    });
    await whHandler({
      pspEventId: `evt_pro_${randomUUID()}`,
      type: 'payee.active',
      occurredAt: new Date(),
      payload: { pspRecipientRef: proPayee.psp_recipient_ref },
    });

    const dbPartAfter = await tenantDb
      .selectFrom('payments_split_part')
      .select(['status', 'payee_id'])
      .where('id', '=', proPart.id)
      .executeTakeFirstOrThrow();
    expect(dbPartAfter.status).toBe('settled');
    expect(dbPartAfter.payee_id).toBe(proPayee.payee_id);
  });

  it('(e) financeSummary e monthlyMetrics reconhecem novas partes/métodos, excluem anulados e on_site_* de to_receive_cents', async () => {
    const day = '2026-11-15';
    const at = new Date(`${day}T12:00:00.000Z`);
    const branchId = randomUUID();
    const cardPayId = `pay_${randomUUID().replace(/-/g, '').slice(0, 6)}_card001_0000001`;
    const legacyApptId = 'apt_legacy_26_000000000001';

    await tenantDb
      .insertInto('payments_payment')
      .values({
        id: cardPayId,
        appointment_id: legacyApptId,
        appointment_ref: null,
        consumer_id: randomUUID(),
        branch_id: branchId,
        kind: 'full',
        method: 'card',
        state: 'approved',
        amount_cents: '10000',
        psp_fee_cents: '300',
        idempotency_key: `fin_card_${cardPayId}`,
        psp_payment_ref: `psp_${cardPayId}`,
        last_psp_event_at: at,
        created_at: at,
      })
      .execute();
    await tenantDb.transaction().execute((trx) =>
      buildAndPersistSplit(trx, {
        paymentId: cardPayId,
        grossCents: money(10_000n),
        pspFeeCents: money(300n),
        feeConfigVersionId: `fcv_${randomUUID().replace(/-/g, '').slice(0, 6)}_fin0001_0000001`,
        takeRateBps: 500, // 500 koovela_take
        bookingFeeCents: money(200n), // 200 koovela_booking_fee
        idleFeeBps: 100, // 100 koovela_idle_fee
        businessPayeeId: `pay_${randomUUID().replace(/-/g, '').slice(0, 6)}_biz0001_0000001`,
      }),
    );

    // On-site active payment (counted in received_cents, excluded from to_receive_cents).
    const onSiteOk = await recordOnSitePayment(tenantDb, {
      tenantId: TENANT_ID,
      appointmentId: randomUUID(),
      branchId,
      idempotencyKey: `fin_os_ok_${randomUUID()}`,
      method: 'on_site_cash',
      amountCents: 4_000n,
      actor: ownerActor,
      now: at,
    });
    await tenantDb
      .updateTable('payments_payment')
      .set({ created_at: at })
      .where('id', '=', onSiteOk.payment_id)
      .execute();

    // On-site voided payment (excluded from totals and metrics, publishes voided event).
    const onSiteVoid = await recordOnSitePayment(tenantDb, {
      tenantId: TENANT_ID,
      appointmentId: randomUUID(),
      branchId,
      idempotencyKey: `fin_os_vd_${randomUUID()}`,
      method: 'on_site_pix',
      amountCents: 9_000n,
      actor: ownerActor,
      now: at,
    });
    await tenantDb
      .updateTable('payments_payment')
      .set({ created_at: at })
      .where('id', '=', onSiteVoid.payment_id)
      .execute();
    await voidOnSitePayment(tenantDb, {
      tenantId: TENANT_ID,
      paymentId: onSiteVoid.payment_id,
      actor: ownerActor,
      now: new Date(at.getTime() + 60_000),
    });

    const voidRow = await tenantDb
      .selectFrom('payments_payment')
      .select(['state', 'branch_id'])
      .where('id', '=', onSiteVoid.payment_id)
      .executeTakeFirstOrThrow();
    expect(voidRow.state).toBe('voided');
    expect(voidRow.branch_id).toBe(branchId);

    const voidEvt = await tenantDb
      .selectFrom('payments_outbox')
      .select(['exchange', 'event_type'])
      .where('event_type', '=', 'payments.payment.voided.v1')
      .executeTakeFirst();
    expect(voidEvt).toMatchObject({ exchange: 'payments.events', event_type: 'payments.payment.voided.v1' });

    // Legacy voided row: state stays 'approved' while voided_at IS NOT NULL (exercises .where('voided_at', 'is', null)).
    const legacyVoidId = `pay_${randomUUID().replace(/-/g, '').slice(0, 6)}_lvoid01_0000001`;
    await tenantDb
      .insertInto('payments_payment')
      .values({
        id: legacyVoidId,
        appointment_id: `apt_lvoid_26_00000000001`,
        appointment_ref: null,
        consumer_id: randomUUID(),
        branch_id: branchId,
        kind: 'full',
        method: 'pix',
        state: 'approved',
        amount_cents: '7500',
        psp_fee_cents: '0',
        idempotency_key: `fin_lvoid_${legacyVoidId}`,
        psp_payment_ref: `psp_${legacyVoidId}`,
        last_psp_event_at: at,
        voided_at: new Date(at.getTime() + 30_000),
        created_at: at,
      })
      .execute();

    const sum = await financeSummary(tenantDb, { from: day, to: day, branchIds: [branchId] });
    // received = 10_000 (card) + 4_000 (on_site_cash), voided 9_000 AND legacy approved+voided_at 7_500 excluded.
    expect(sum.totals.received_cents).toBe(14_000n);
    // koovela_fees = 500 + 200 + 100 = 800.
    expect(sum.totals.koovela_fees_cents).toBe(800n);
    // to_receive = 10_000 - 300 - 800 = 8_900 (on_site_cash 4_000 excluded!).
    expect(sum.totals.to_receive_cents).toBe(8_900n);

    // Chargeback opened -> reduces to_receive_cents; chargeback won -> restores to_receive_cents.
    const cbRef1 = `chb_fin_win_${randomUUID()}`;
    await handleChargebackWebhookEvent(
      { tenantDb },
      {
        tenantId: TENANT_ID,
        eventType: 'chargeback.opened',
        occurredAt: new Date(at.getTime() + 120_000),
        correlationId: randomUUID(),
        payload: { paymentId: cardPayId, pspChargebackRef: cbRef1, amountCents: 3_000, reasonCode: 'dispute' },
      },
    );
    const sumAfterCbOpen = await financeSummary(tenantDb, { from: day, to: day, branchIds: [branchId] });
    expect(sumAfterCbOpen.totals.to_receive_cents).toBe(5_900n);

    await handleChargebackWebhookEvent(
      { tenantDb },
      {
        tenantId: TENANT_ID,
        eventType: 'chargeback.won',
        occurredAt: new Date(at.getTime() + 180_000),
        correlationId: randomUUID(),
        payload: { paymentId: cardPayId, pspChargebackRef: cbRef1 },
      },
    );
    const sumAfterCbWon = await financeSummary(tenantDb, { from: day, to: day, branchIds: [branchId] });
    expect(sumAfterCbWon.totals.to_receive_cents).toBe(8_900n);

    // Second chargeback opened + lost -> stays permanently deducted from to_receive_cents.
    const cbRef2 = `chb_fin_lost_${randomUUID()}`;
    await handleChargebackWebhookEvent(
      { tenantDb },
      {
        tenantId: TENANT_ID,
        eventType: 'chargeback.opened',
        occurredAt: new Date(at.getTime() + 240_000),
        correlationId: randomUUID(),
        payload: { paymentId: cardPayId, pspChargebackRef: cbRef2, amountCents: 2_000, reasonCode: 'fraud' },
      },
    );
    await handleChargebackWebhookEvent(
      { tenantDb },
      {
        tenantId: TENANT_ID,
        eventType: 'chargeback.lost',
        occurredAt: new Date(at.getTime() + 300_000),
        correlationId: randomUUID(),
        payload: { paymentId: cardPayId, pspChargebackRef: cbRef2 },
      },
    );
    const sumAfterCbLost = await financeSummary(tenantDb, { from: day, to: day, branchIds: [branchId] });
    expect(sumAfterCbLost.totals.to_receive_cents).toBe(6_900n);

    // Normal settled refund journal (`merchant_payable` reversal) reduces to_receive_cents.
    const normRefundId = `rfd_${randomUUID().replace(/-/g, '').slice(0, 6)}_norm001_0000001`;
    await tenantDb
      .insertInto('payments_refund')
      .values({
        id: normRefundId,
        payment_id: cardPayId,
        origin: 'policy',
        state: 'settled',
        amount_cents: '1000',
        reason: 'Estorno normal de teste',
        actor_id: ownerActor.id,
        created_at: at,
      })
      .execute();
    await tenantDb.transaction().execute((trx) =>
      persistJournalEntry(
        trx,
        buildJournalEntry({
          kind: 'refund_settled',
          referenceId: normRefundId,
          postings: [
            { accountCode: 'psp_receivable', amountCents: -1_000n as unknown as ReturnType<typeof money> },
            { accountCode: 'merchant_payable', amountCents: 1_000n as unknown as ReturnType<typeof money> },
          ],
        }),
      ),
    );
    const sumAfterNormRefund = await financeSummary(tenantDb, { from: day, to: day, branchIds: [branchId] });
    expect(sumAfterNormRefund.totals.to_receive_cents).toBe(5_900n);

    // Manual settled refund with `payee_payout_debt` also reduces to_receive_cents.
    const debtBizPayeeId = `pay_${randomUUID().replace(/-/g, '').slice(0, 6)}_dbiz001_0000001`;
    const debtPayId = `pay_${randomUUID().replace(/-/g, '').slice(0, 6)}_debt001_0000001`;
    const debtProvider = new FakePaymentProvider();
    const debtPsp = await debtProvider.createPayment({
      idempotencyKey: `fin_debt_${debtPayId}`,
      amountCents: money(5_000n),
      method: 'credit_card',
      cardToken: 'tok_ok',
      splits: [],
    });
    await tenantDb
      .insertInto('payments_payment')
      .values({
        id: debtPayId,
        appointment_id: null,
        appointment_ref: randomUUID(),
        consumer_id: randomUUID(),
        branch_id: branchId,
        kind: 'full',
        method: 'card',
        state: 'approved',
        amount_cents: '5000',
        psp_fee_cents: '100',
        idempotency_key: `fin_debt_${debtPayId}`,
        psp_payment_ref: debtPsp.pspPaymentRef,
        last_psp_event_at: at,
        created_at: at,
      })
      .execute();
    await tenantDb.transaction().execute((trx) =>
      buildAndPersistSplit(trx, {
        paymentId: debtPayId,
        grossCents: money(5_000n),
        pspFeeCents: money(100n),
        feeConfigVersionId: `fcv_${randomUUID().replace(/-/g, '').slice(0, 6)}_dbt0001_0000001`,
        takeRateBps: 0,
        bookingFeeCents: money(0n),
        businessPayeeId: debtBizPayeeId,
      }),
    );
    const refundAt = new Date(at.getTime() + 360_000);
    await executeManualRefund(
      { tenantDb, provider: debtProvider, now: () => refundAt },
      {
        tenantId: TENANT_ID,
        paymentId: debtPayId,
        amountCents: money(2_000n),
        reason: 'Estorno com débito de repasse',
        idempotencyKey: `rfd_debt_${randomUUID()}`,
        actor: {
          ...ownerActor,
          authTime: Math.floor(refundAt.getTime() / 1000),
          isSupportSession: false,
        },
      },
    );
    // Align refund created_at to the queried day so refund totals stay consistent.
    await tenantDb
      .updateTable('payments_refund')
      .set({ created_at: at })
      .where('payment_id', '=', debtPayId)
      .execute();
    const debtPosting = await tenantDb
      .selectFrom('payments_posting')
      .select(['account_code', 'amount_cents'])
      .where('account_code', '=', 'payee_payout_debt')
      .executeTakeFirst();
    expect(debtPosting).toBeDefined();
    expect(BigInt(debtPosting!.amount_cents)).toBe(1_960n);
    const sumAfterDebtRefund = await financeSummary(tenantDb, { from: day, to: day, branchIds: [branchId] });
    // cardPayId remaining: 5_900; debtPayId payable 4_900 - payout_debt reversal floor(2_000 * 4_900 / 5_000) = 1_960 -> 2_940; total = 8_840.
    expect(sumAfterDebtRefund.totals.to_receive_cents).toBe(5_900n + 2_940n);

    const metrics = await monthlyMetrics(tenantDb, '2026-11', {
      tenantId: TENANT_ID,
      scheduling: {
        async getAppointmentStates(_tid, ids) {
          return new Map(ids.map((id) => [id, id === legacyApptId ? 'CONCLUIDO' : 'CONFIRMADO']));
        },
      },
    });
    expect(metrics.gmv_cents).toBe(19_000n);
    expect(metrics.online_gmv_cents).toBe(15_000n);
    expect(metrics.koovela_fees_cents).toBe(800n);
    expect(metrics.completed_paid_appointments).toBe(1);
  });

  it('(f) savedCardsAnonymizeJob anonimiza apenas cartões removidos há >= 30 dias', async () => {
    const now = new Date('2026-12-20T00:00:00.000Z');
    const oldCard = await saveCard(platformDb, {
      consumerId: randomUUID(),
      pspCardToken: 'tok_old_31d',
      brand: 'visa',
      last4: '1234',
      expMonth: 10,
      expYear: 2029,
      now,
    });
    const recentCard = await saveCard(platformDb, {
      consumerId: randomUUID(),
      pspCardToken: 'tok_recent_10d',
      brand: 'mastercard',
      last4: '5678',
      expMonth: 11,
      expYear: 2029,
      now,
    });

    await platformDb
      .updateTable('payments_saved_card')
      .set({ removed_at: new Date(now.getTime() - 31 * 86_400_000) })
      .where('id', '=', oldCard.card_id)
      .execute();
    await platformDb
      .updateTable('payments_saved_card')
      .set({ removed_at: new Date(now.getTime() - 10 * 86_400_000) })
      .where('id', '=', recentCard.card_id)
      .execute();

    const job = savedCardsAnonymizeJob({ now: () => now });
    const count = await job.run(platformDb);
    expect(count).toBe(1);

    const oldRow = await platformDb
      .selectFrom('payments_saved_card')
      .select(['psp_card_token', 'brand', 'last4', 'exp_month', 'exp_year'])
      .where('id', '=', oldCard.card_id)
      .executeTakeFirstOrThrow();
    expect(oldRow).toMatchObject({
      psp_card_token: '',
      brand: '',
      last4: '0000',
      exp_month: 0,
      exp_year: 0,
    });

    const recentRow = await platformDb
      .selectFrom('payments_saved_card')
      .select(['psp_card_token', 'brand', 'last4'])
      .where('id', '=', recentCard.card_id)
      .executeTakeFirstOrThrow();
    expect(recentRow.psp_card_token).toBe('tok_recent_10d');
    expect(recentRow.last4).toBe('5678');
  });

  it('(g) reconcileUnknownPayments resolve pagamento unknown com psp_payment_ref null via idempotencyKey', async () => {
    const provider = new FakePaymentProvider();
    const businessId = randomUUID();
    const reg = await registerPayee(tenantDb, provider, {
      tenantId: TENANT_ID,
      level: 'business',
      ownerRef: businessId,
      holderKind: 'pj',
      holderName: 'Salão Idem Lookup LTDA',
      holderDocument: '12345678000199',
      bankAccount: { bank_code: '001', branch: '0001', account: '77777', type: 'checking' },
      actor: ownerActor,
    });
    await applyPayeeWebhookState(tenantDb, {
      tenantId: TENANT_ID,
      pspRecipientRef: reg.psp_recipient_ref,
      state: 'active',
      correlationId: randomUUID(),
    });

    const idemKey = `idem_unk_null_${randomUUID()}`;
    provider.setNextPaymentBehavior('timeout');
    const created = await payAppointment(
      { tenantDb, platformDb, provider },
      {
        tenantId: TENANT_ID,
        appointmentId: randomUUID(),
        businessId,
        consumerId: randomUUID(),
        idempotencyKey: idemKey,
        amountCents: 7_000n,
        method: 'pix',
        correlationId: randomUUID(),
      },
    );
    expect(created.state).toBe('unknown');
    expect(created.psp_payment_ref).toBeNull();

    // PSP actually processed the payment under that idempotency key.
    provider.setPaymentStatusByIdempotencyKey(idemKey, 'fake_pay_recovered_99', 'approved', money(140n));
    const res = await reconcileUnknownPayments({
      tenantDb,
      provider,
      tenantId: TENANT_ID,
    });
    expect(res.resolved).toBe(1);

    const row = await tenantDb
      .selectFrom('payments_payment')
      .select(['state', 'psp_payment_ref', 'psp_fee_cents'])
      .where('id', '=', created.payment_id)
      .executeTakeFirstOrThrow();
    expect(row.state).toBe('approved');
    expect(row.psp_payment_ref).toBe('fake_pay_recovered_99');
    expect(BigInt(row.psp_fee_cents)).toBe(140n);
  });

  it('(h) rotas revoke-recurring-consent, pay payment-request, tenant chargebacks, support_session/step-up payees e flags reais', async () => {
    const provider = new FakePaymentProvider();
    const flags = new ServerFlags({
      get: async () => ({
        version: 'v1',
        environment: 'test',
        flags: {
          'payments.enabled': { type: 'release', safe_value: false, client: true, state: 'active', config: { default: true } },
          'payments.checkout_kill': { type: 'kill_switch', safe_value: true, client: true, state: 'active', config: { default: true } },
        },
      }),
    });
    await flags.refresh();

    const app = Fastify();
    await app.register(paymentsPlugin, {
      platformDb,
      tenantDb: (tid) => (tid === TENANT_ID ? tenantDb : (() => { throw new Error('unexpected tenant'); })()),
      provider,
      flags,
      gatewayToken: () => GW,
    });

    const consumerId = randomUUID();
    const businessId = randomUUID();
    const payee = await registerPayee(tenantDb, provider, {
      tenantId: TENANT_ID,
      level: 'business',
      ownerRef: businessId,
      holderKind: 'pj',
      holderName: 'Salão Rotas LTDA',
      holderDocument: '12345678000199',
      bankAccount: { bank_code: '001', branch: '0001', account: '88888', type: 'checking' },
      actor: ownerActor,
    });
    await applyPayeeWebhookState(tenantDb, {
      tenantId: TENANT_ID,
      pspRecipientRef: payee.psp_recipient_ref,
      state: 'active',
      correlationId: randomUUID(),
    });

    // 1. Revoke recurring consent route.
    const card = await saveCard(platformDb, {
      consumerId,
      pspCardToken: 'tok_rec_revoke_1',
      brand: 'visa',
      last4: '9999',
      expMonth: 12,
      expYear: 2032,
      consentPurchase: true,
      consentRecurring: true,
    });
    const revRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/cards/${card.card_id}/revoke-recurring-consent`,
      headers: authHeaders({ kind: 'consumer', subjectId: consumerId, roles: 'consumer' }),
    });
    expect(revRes.statusCode, revRes.body).toBe(200);
    expect(revRes.json()).toMatchObject({ card_id: card.card_id, revoked: true });
    const revEvt = await tenantDb
      .selectFrom('payments_outbox')
      .select(['exchange', 'event_type'])
      .where('event_type', '=', 'payments.card_consent.revoked.v1')
      .executeTakeFirst();
    expect(revEvt).toMatchObject({ exchange: 'payments.events' });

    // 2. Pay payment-request route (idempotent + marks paid atomically).
    const pr = await createPaymentRequest(tenantDb, {
      tenantId: TENANT_ID,
      appointmentId: randomUUID(),
      consumerId,
      kind: 'remainder',
      amountCents: 3_500n,
      actor: ownerActor,
    });
    const idemPr = `idem_pr_pay_${randomUUID()}`;
    const prPay1 = await app.inject({
      method: 'POST',
      url: `/v1/consumer/payment-requests/${pr.request_id}/payments`,
      headers: {
        ...authHeaders({ kind: 'consumer', subjectId: consumerId, roles: 'consumer' }),
        'idempotency-key': idemPr,
      },
      payload: { method: 'card', card_token: 'tok_ok' },
    });
    expect(prPay1.statusCode, prPay1.body).toBe(201);
    const prRow = await tenantDb
      .selectFrom('payments_payment_request')
      .select(['state', 'payment_id', 'paid_at'])
      .where('id', '=', pr.request_id)
      .executeTakeFirstOrThrow();
    expect(prRow.state).toBe('paid');
    expect(prRow.payment_id).toBe(prPay1.json().payment_id);
    expect(prRow.paid_at).not.toBeNull();

    // Replay same Idempotency-Key returns same payment.
    const prPay2 = await app.inject({
      method: 'POST',
      url: `/v1/consumer/payment-requests/${pr.request_id}/payments`,
      headers: {
        ...authHeaders({ kind: 'consumer', subjectId: consumerId, roles: 'consumer' }),
        'idempotency-key': idemPr,
      },
      payload: { method: 'card', card_token: 'tok_ok' },
    });
    expect(prPay2.statusCode).toBe(201);
    expect(prPay2.json().payment_id).toBe(prPay1.json().payment_id);

    // 2b. Pix pending payment-request MUST stay `pending` (paid_at null) until webhook `payment.approved`.
    const prPix = await createPaymentRequest(tenantDb, {
      tenantId: TENANT_ID,
      appointmentId: randomUUID(),
      consumerId,
      kind: 'difference',
      amountCents: 2_500n,
      actor: ownerActor,
    });
    const prPixRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/payment-requests/${prPix.request_id}/payments`,
      headers: {
        ...authHeaders({ kind: 'consumer', subjectId: consumerId, roles: 'consumer' }),
        'idempotency-key': `idem_pr_pix_${randomUUID()}`,
      },
      payload: { method: 'pix' },
    });
    expect(prPixRes.statusCode, prPixRes.body).toBe(201);
    expect(prPixRes.json().state).toBe('pending');
    const prPixBefore = await tenantDb
      .selectFrom('payments_payment_request')
      .select(['state', 'payment_id', 'paid_at'])
      .where('id', '=', prPix.request_id)
      .executeTakeFirstOrThrow();
    expect(prPixBefore.state).toBe('pending');
    expect(prPixBefore.payment_id).toBe(prPixRes.json().payment_id);
    expect(prPixBefore.paid_at).toBeNull();

    const whPix = createPaymentWebhookEventHandler({
      tenantDb,
      provider,
      resolveTenantId: () => TENANT_ID,
      buildAndPersistSplit,
    });
    await whPix({
      pspEventId: `evt_pr_pix_${randomUUID()}`,
      type: 'payment.approved',
      occurredAt: new Date(),
      payload: { pspPaymentRef: prPixRes.json().psp_payment_ref, pspFeeCents: 50 },
    });
    const prPixAfter = await tenantDb
      .selectFrom('payments_payment_request')
      .select(['state', 'paid_at'])
      .where('id', '=', prPix.request_id)
      .executeTakeFirstOrThrow();
    expect(prPixAfter.state).toBe('paid');
    expect(prPixAfter.paid_at).not.toBeNull();

    // 2c. Timeout unknown payment-request MUST stay `pending` (paid_at null) until reconciled as approved.
    const prUnk = await createPaymentRequest(tenantDb, {
      tenantId: TENANT_ID,
      appointmentId: randomUUID(),
      consumerId,
      kind: 'remainder',
      amountCents: 1_800n,
      actor: ownerActor,
    });
    const idemPrUnk = `idem_pr_unk_${randomUUID()}`;
    provider.setNextPaymentBehavior('timeout');
    const prUnkRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/payment-requests/${prUnk.request_id}/payments`,
      headers: {
        ...authHeaders({ kind: 'consumer', subjectId: consumerId, roles: 'consumer' }),
        'idempotency-key': idemPrUnk,
      },
      payload: { method: 'pix' },
    });
    expect(prUnkRes.statusCode, prUnkRes.body).toBe(201);
    expect(prUnkRes.json().state).toBe('unknown');
    const prUnkBefore = await tenantDb
      .selectFrom('payments_payment_request')
      .select(['state', 'payment_id', 'paid_at'])
      .where('id', '=', prUnk.request_id)
      .executeTakeFirstOrThrow();
    expect(prUnkBefore.state).toBe('pending');
    expect(prUnkBefore.payment_id).toBe(prUnkRes.json().payment_id);
    expect(prUnkBefore.paid_at).toBeNull();

    provider.setPaymentStatusByIdempotencyKey(idemPrUnk, 'fake_pr_unk_resolved_1', 'approved', money(30n));
    await reconcileUnknownPayments({
      tenantDb,
      provider,
      tenantId: TENANT_ID,
      onApproved: (approvedInput) =>
        handlePaymentApproved({ tenantDb, provider, buildAndPersistSplit }, approvedInput),
    });
    const prUnkAfter = await tenantDb
      .selectFrom('payments_payment_request')
      .select(['state', 'paid_at'])
      .where('id', '=', prUnk.request_id)
      .executeTakeFirstOrThrow();
    expect(prUnkAfter.state).toBe('paid');
    expect(prUnkAfter.paid_at).not.toBeNull();

    // 2d. On-site and void routes MUST reject support_session with 403.
    const supHeaders = authHeaders({
      kind: 'support',
      subjectId: randomUUID(),
      roles: 'owner,support',
      supportSessionId: randomUUID(),
    });
    const supOnSite = await app.inject({
      method: 'POST',
      url: `/v1/tenant/appointments/${randomUUID()}/on-site-payments`,
      headers: { ...supHeaders, 'idempotency-key': `idem_sup_os_${randomUUID()}` },
      payload: { method: 'on_site_cash', amount: { amount_cents: 1_000, currency: 'BRL' } },
    });
    expect(supOnSite.statusCode).toBe(403);
    const supVoid = await app.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${prPay1.json().payment_id}/void`,
      headers: supHeaders,
    });
    expect(supVoid.statusCode).toBe(403);

    // 3. Tenant chargebacks route + support_session blocked.
    await handleChargebackWebhookEvent(
      { tenantDb },
      {
        tenantId: TENANT_ID,
        eventType: 'chargeback.opened',
        occurredAt: new Date(Date.now() + 1000),
        correlationId: randomUUID(),
        payload: {
          paymentId: prPay1.json().payment_id,
          pspChargebackRef: `chb_rt_${randomUUID()}`,
          amountCents: 3500,
          reasonCode: 'dispute',
        },
      },
    );
    const cbSupport = await app.inject({
      method: 'GET',
      url: '/v1/tenant/chargebacks',
      headers: authHeaders({
        kind: 'support',
        subjectId: randomUUID(),
        roles: 'owner,support',
        supportSessionId: randomUUID(),
      }),
    });
    expect(cbSupport.statusCode).toBe(403);
    const cbOwner = await app.inject({
      method: 'GET',
      url: '/v1/tenant/chargebacks',
      headers: authHeaders({ kind: 'staff', subjectId: ownerActor.id, roles: 'owner' }),
    });
    expect(cbOwner.statusCode, cbOwner.body).toBe(200);
    expect(cbOwner.json().items.some((i: { payment_id: string }) => i.payment_id === prPay1.json().payment_id)).toBe(true);

    // 4. Payees blocks support_session, professional ownership & stale auth_time even with spoofed x-reauthenticated.
    const supPayee = await app.inject({
      method: 'PUT',
      url: `/v1/tenant/payees/${payee.payee_id}/bank-account`,
      headers: authHeaders({
        kind: 'support',
        subjectId: randomUUID(),
        roles: 'owner,support',
        supportSessionId: randomUUID(),
      }),
      payload: { bank_account: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' } },
    });
    expect(supPayee.statusCode).toBe(403);

    const stalePayee = await app.inject({
      method: 'PUT',
      url: `/v1/tenant/payees/${payee.payee_id}/bank-account`,
      headers: {
        ...authHeaders({
          kind: 'staff',
          subjectId: ownerActor.id,
          roles: 'owner',
          authTime: Math.floor(Date.now() / 1000) - 600,
        }),
        'x-reauthenticated': 'true',
      },
      payload: { bank_account: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' } },
    });
    expect(stalePayee.statusCode).toBe(403);

    const proWrongOwner = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payees',
      headers: authHeaders({ kind: 'staff', subjectId: randomUUID(), roles: 'professional' }),
      payload: {
        level: 'business',
        owner_ref: businessId,
        holder_kind: 'pj',
        holder_name: 'Tentativa Pro',
        holder_document: '12345678000199',
        bank_account: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
      },
    });
    expect(proWrongOwner.statusCode).toBe(403);

    // 5. 6th card refusal emits payments.card_attempts.limited.v1 (zero PII).
    const limitConsumer = randomUUID();
    for (let i = 0; i < 5; i += 1) {
      await payAppointment(
        { tenantDb, platformDb, provider },
        {
          tenantId: TENANT_ID,
          appointmentId: randomUUID(),
          businessId,
          consumerId: limitConsumer,
          idempotencyKey: `idem_lim_rt_${i}_${randomUUID()}`,
          amountCents: 2_000n,
          method: 'card',
          cardToken: 'tok_refuse',
          correlationId: randomUUID(),
        },
      );
    }
    await expect(
      payAppointment(
        { tenantDb, platformDb, provider },
        {
          tenantId: TENANT_ID,
          appointmentId: randomUUID(),
          businessId,
          consumerId: limitConsumer,
          idempotencyKey: `idem_lim_rt_6_${randomUUID()}`,
          amountCents: 2_000n,
          method: 'card',
          cardToken: 'tok_ok',
          correlationId: randomUUID(),
        },
      ),
    ).rejects.toMatchObject({ status: 429, code: 'payments.card_attempts_limited' });

    const limitEvt = await tenantDb
      .selectFrom('payments_outbox')
      .select(['exchange', 'event_type', 'payload'])
      .where('event_type', '=', 'payments.card_attempts.limited.v1')
      .executeTakeFirstOrThrow();
    expect(limitEvt.exchange).toBe('payments.events');
    expect(JSON.stringify(limitEvt.payload)).toContain(limitConsumer);

    await app.close();
  });
});

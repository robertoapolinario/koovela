import { randomUUID } from 'node:crypto';
import { enqueue } from '@koovela/platform-outbox';
import type { PaymentProvider, StatementEntry } from '@koovela/platform-payments';
import { sql, type Kysely, type Transaction } from 'kysely';
import { appointmentOf } from '../checkout/payment-appointment.ts';
import { PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE } from '../refunds/settle.ts';
import { reconciliationIssuesTotal, reconciliationRunsTotal } from '../metrics.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Trx = Transaction<any>;

const DAY_MS = 86_400_000;

/** Tipos de divergência da conciliação diária (REQ-PAG-072). */
export type ReconciliationIssueKind =
  | 'missing_in_psp'
  | 'missing_locally'
  | 'amount_mismatch'
  | 'fee_mismatch'
  | 'refund_missing_in_psp'
  | 'refund_missing_locally'
  | 'refund_amount_mismatch'
  | 'chargeback_missing_locally';

export interface ReconciliationIssueDraft {
  readonly kind: ReconciliationIssueKind;
  /** Chave estável dentro da rodada (tipo + referência), para a rodada ser idempotente. */
  readonly key: string;
  readonly paymentId: string | null;
  readonly refs: Record<string, string>;
  readonly expectedCents: bigint | null;
  readonly actualCents: bigint | null;
}

export interface ReconciliationResult {
  readonly runId: string;
  readonly runDate: string;
  readonly issues: number;
  readonly alreadyDone: boolean;
}

export function generateReconciliationId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7 (avoids audit PII digit heuristic).
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

function dayBounds(runDate: string): { readonly from: Date; readonly to: Date } {
  const from = new Date(`${runDate}T00:00:00.000Z`);
  return { from, to: new Date(from.getTime() + DAY_MS) };
}

const RECEIVED_STATES = ['approved', 'partially_refunded', 'refunded', 'charged_back'];
const ONLINE_METHODS = ['pix', 'credit_card', 'debit_card'];

/**
 * Compara o registro local de um dia com o extrato do PSP (REQ-PAG-072): pagamentos (valor e taxa efetiva do
 * PSP contra a prevista), estornos e chargebacks. O extrato é lido com um dia de folga de cada lado, para um
 * lançamento perto da meia-noite não virar divergência; só entram na rodada os lançamentos do dia.
 * Repasses ficam de fora até existir o registro local deles (depende do PSP, T010).
 */
export async function findReconciliationIssues(
  db: Db,
  provider: PaymentProvider,
  runDate: string,
): Promise<readonly ReconciliationIssueDraft[]> {
  const { from, to } = dayBounds(runDate);
  const statement = await provider.getStatement({
    from: new Date(from.getTime() - DAY_MS),
    to: new Date(to.getTime() + DAY_MS),
  });
  const inDay = (e: StatementEntry) => e.occurredAt >= from && e.occurredAt < to;
  const byRef = new Map(statement.map((e) => [e.pspRef, e]));
  const issues: ReconciliationIssueDraft[] = [];

  const payments = await db
    .selectFrom('payments_payment')
    .select([
      'id',
      'appointment_id',
      'appointment_ref',
      'amount_cents',
      'psp_fee_cents',
      'psp_payment_ref',
    ])
    .where('psp_payment_ref', 'is not', null)
    .where('state', 'in', RECEIVED_STATES)
    .where('method', 'in', ONLINE_METHODS)
    .where(sql<Date>`COALESCE(last_psp_event_at, created_at)`, '>=', from)
    .where(sql<Date>`COALESCE(last_psp_event_at, created_at)`, '<', to)
    .execute();
  for (const p of payments) {
    const ref = String(p.psp_payment_ref);
    const entry = byRef.get(ref);
    const refs = { psp_payment_ref: ref, appointment_id: appointmentOf(p) };
    const amount = BigInt(p.amount_cents);
    if (!entry || entry.kind !== 'payment') {
      issues.push({
        kind: 'missing_in_psp',
        key: `missing_in_psp:${ref}`,
        paymentId: p.id,
        refs,
        expectedCents: amount,
        actualCents: null,
      });
      continue;
    }
    if (entry.amountCents.cents !== amount) {
      issues.push({
        kind: 'amount_mismatch',
        key: `amount_mismatch:${ref}`,
        paymentId: p.id,
        refs,
        expectedCents: amount,
        actualCents: entry.amountCents.cents,
      });
    }
    const expectedFee = BigInt(p.psp_fee_cents ?? 0);
    const actualFee = entry.feeCents?.cents ?? 0n;
    if (actualFee !== expectedFee) {
      issues.push({
        kind: 'fee_mismatch',
        key: `fee_mismatch:${ref}`,
        paymentId: p.id,
        refs,
        expectedCents: expectedFee,
        actualCents: actualFee,
      });
    }
  }

  const refunds = await db
    .selectFrom('payments_refund')
    .select(['id', 'payment_id', 'amount_cents', 'psp_refund_ref'])
    .where('psp_refund_ref', 'is not', null)
    .where('state', '=', 'settled')
    .where('created_at', '>=', from)
    .where('created_at', '<', to)
    .execute();
  for (const r of refunds) {
    const ref = String(r.psp_refund_ref);
    const entry = byRef.get(ref);
    const refs = { psp_refund_ref: ref };
    const amount = BigInt(r.amount_cents);
    if (!entry || entry.kind !== 'refund') {
      issues.push({
        kind: 'refund_missing_in_psp',
        key: `refund_missing_in_psp:${ref}`,
        paymentId: r.payment_id,
        refs,
        expectedCents: amount,
        actualCents: null,
      });
    } else if (entry.amountCents.cents !== amount) {
      issues.push({
        kind: 'refund_amount_mismatch',
        key: `refund_amount_mismatch:${ref}`,
        paymentId: r.payment_id,
        refs,
        expectedCents: amount,
        actualCents: entry.amountCents.cents,
      });
    }
  }

  const dayEntries = statement.filter(inDay);
  const paymentRefs = dayEntries.filter((e) => e.kind === 'payment').map((e) => e.pspRef);
  const refundRefs = dayEntries.filter((e) => e.kind === 'refund').map((e) => e.pspRef);
  const chargebackRefs = dayEntries.filter((e) => e.kind === 'chargeback').map((e) => e.pspRef);

  const knownPayments = new Set(
    paymentRefs.length === 0
      ? []
      : (
          await db
            .selectFrom('payments_payment')
            .select('psp_payment_ref')
            .where('psp_payment_ref', 'in', paymentRefs)
            .execute()
        ).map((r) => String(r.psp_payment_ref)),
  );
  for (const ref of paymentRefs) {
    if (knownPayments.has(ref)) continue;
    const e = byRef.get(ref)!;
    issues.push({
      kind: 'missing_locally',
      key: `missing_locally:${ref}`,
      paymentId: null,
      refs: { psp_payment_ref: ref },
      expectedCents: null,
      actualCents: e.amountCents.cents,
    });
  }

  const knownRefunds = new Set(
    refundRefs.length === 0
      ? []
      : (
          await db
            .selectFrom('payments_refund')
            .select('psp_refund_ref')
            .where('psp_refund_ref', 'in', refundRefs)
            .execute()
        ).map((r) => String(r.psp_refund_ref)),
  );
  for (const ref of refundRefs) {
    if (knownRefunds.has(ref)) continue;
    const e = byRef.get(ref)!;
    issues.push({
      kind: 'refund_missing_locally',
      key: `refund_missing_locally:${ref}`,
      paymentId: null,
      refs: {
        psp_refund_ref: ref,
        ...(e.pspPaymentRef ? { psp_payment_ref: e.pspPaymentRef } : {}),
      },
      expectedCents: null,
      actualCents: e.amountCents.cents,
    });
  }

  const knownChargebacks = new Set(
    chargebackRefs.length === 0
      ? []
      : (
          await db
            .selectFrom('payments_chargeback')
            .select('psp_chargeback_ref')
            .where('psp_chargeback_ref', 'in', chargebackRefs)
            .execute()
        ).map((r) => String(r.psp_chargeback_ref)),
  );
  for (const ref of chargebackRefs) {
    if (knownChargebacks.has(ref)) continue;
    const e = byRef.get(ref)!;
    issues.push({
      kind: 'chargeback_missing_locally',
      key: `chargeback_missing_locally:${ref}`,
      paymentId: null,
      refs: {
        psp_chargeback_ref: ref,
        ...(e.pspPaymentRef ? { psp_payment_ref: e.pspPaymentRef } : {}),
      },
      expectedCents: null,
      actualCents: e.amountCents.cents,
    });
  }

  return issues;
}

/**
 * Rodada diária da conciliação de um tenant (T051). Idempotente por dia: uma rodada concluída não roda de
 * novo, e a chave única (rodada, divergência) impede duplicar itens se uma rodada interrompida for retomada.
 * Cada divergência nova vai para a fila do back-office e publica `payments.reconciliation.mismatch.v1`, que
 * alerta o Financeiro/Ops e o SRE no mesmo dia.
 */
export async function runReconciliation(
  db: Db,
  provider: PaymentProvider,
  input: {
    readonly tenantId: string;
    readonly runDate: string;
    readonly now?: Date;
    readonly correlationId?: string;
  },
): Promise<ReconciliationResult> {
  const now = input.now ?? new Date();
  const correlationId = input.correlationId ?? randomUUID();
  const existing = await db
    .selectFrom('payments_reconciliation_run')
    .select(['id', 'finished_at', 'issue_count'])
    .where('run_date', '=', input.runDate)
    .executeTakeFirst();
  if (existing?.finished_at) {
    return {
      runId: existing.id,
      runDate: input.runDate,
      issues: Number(existing.issue_count ?? 0),
      alreadyDone: true,
    };
  }
  const runId = existing?.id ?? generateReconciliationId('rcn');
  if (!existing) {
    await db
      .insertInto('payments_reconciliation_run')
      .values({ id: runId, run_date: input.runDate, status: 'running' })
      .execute();
  }

  const drafts = await findReconciliationIssues(db, provider, input.runDate);

  await db.transaction().execute(async (trx: Trx) => {
    for (const d of drafts) {
      const id = generateReconciliationId('ris');
      const inserted = await sql`
        INSERT IGNORE INTO payments_reconciliation_issue
          (id, run_id, payment_id, kind, state, issue_key, refs, expected_cents, actual_cents)
        VALUES (${id}, ${runId}, ${d.paymentId}, ${d.kind}, 'open', ${d.key}, ${JSON.stringify(d.refs)},
          ${d.expectedCents === null ? null : d.expectedCents.toString()},
          ${d.actualCents === null ? null : d.actualCents.toString()})
      `.execute(trx);
      if (Number(inserted.numAffectedRows ?? 0n) === 0) continue;
      reconciliationIssuesTotal.add(1, { kind: d.kind });
      await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
        event_id: randomUUID(),
        event_type: 'payments.reconciliation.mismatch.v1',
        version: 1,
        tenant_id: input.tenantId,
        occurred_at: now.toISOString(),
        actor: { id: 'payments-reconciliation', type: 'system' },
        correlation_id: correlationId,
        data: { issue_id: id, kind: d.kind, run_date: input.runDate },
      });
    }
    await trx
      .updateTable('payments_reconciliation_run')
      .set({
        status: drafts.length > 0 ? 'diverged' : 'ok',
        finished_at: now,
        issue_count: drafts.length,
      })
      .where('id', '=', runId)
      .execute();
  });

  reconciliationRunsTotal.add(1, { status: drafts.length > 0 ? 'diverged' : 'ok' });
  return { runId, runDate: input.runDate, issues: drafts.length, alreadyDone: false };
}

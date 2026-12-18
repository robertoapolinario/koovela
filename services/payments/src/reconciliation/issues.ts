import { randomUUID } from 'node:crypto';
import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import type { Kysely } from 'kysely';
import { PAYMENTS_DOMAIN } from '../refunds/settle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = Kysely<any>;

export interface ReconciliationIssueView {
  readonly issue_id: string;
  readonly run_date: string;
  readonly kind: string;
  readonly state: 'open' | 'closed';
  readonly payment_id: string | null;
  readonly refs: Record<string, string>;
  readonly expected_cents: bigint | null;
  readonly actual_cents: bigint | null;
  readonly created_at: string;
  readonly justification: string | null;
  readonly closed_at: string | null;
}

function parseRefs(raw: unknown): Record<string, string> {
  if (raw === null || raw === undefined) return {};
  return (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, string>;
}

function iso(d: unknown): string {
  return (d instanceof Date ? d : new Date(String(d))).toISOString();
}

/** Fila de divergências do back-office (T051): abertas por padrão, mais antigas primeiro. */
export async function listReconciliationIssues(
  db: Db,
  opts: {
    readonly state?: 'open' | 'closed' | undefined;
    readonly limit?: number | undefined;
  } = {},
): Promise<readonly ReconciliationIssueView[]> {
  const rows = await db
    .selectFrom('payments_reconciliation_issue as i')
    .innerJoin('payments_reconciliation_run as r', 'r.id', 'i.run_id')
    .select([
      'i.id',
      'r.run_date',
      'i.kind',
      'i.state',
      'i.payment_id',
      'i.refs',
      'i.expected_cents',
      'i.actual_cents',
      'i.created_at',
      'i.justification',
      'i.closed_at',
    ])
    .where('i.state', '=', opts.state ?? 'open')
    .orderBy('i.created_at', 'asc')
    .orderBy('i.id', 'asc')
    .limit(opts.limit ?? 100)
    .execute();
  return rows.map((r) => ({
    issue_id: r.id,
    run_date: (r.run_date instanceof Date ? r.run_date.toISOString() : String(r.run_date)).slice(
      0,
      10,
    ),
    kind: r.kind,
    state: r.state,
    payment_id: r.payment_id ?? null,
    refs: parseRefs(r.refs),
    expected_cents: r.expected_cents === null ? null : BigInt(r.expected_cents),
    actual_cents: r.actual_cents === null ? null : BigInt(r.actual_cents),
    created_at: iso(r.created_at),
    justification: r.justification ?? null,
    closed_at: r.closed_at ? iso(r.closed_at) : null,
  }));
}

/**
 * Encerra uma divergência (REQ-PAG-072): só com justificativa de pelo menos 10 caracteres, uma vez só, e com
 * registro na auditoria financeira. Encerrar de novo responde 409.
 */
export async function closeReconciliationIssue(
  db: Db,
  input: {
    readonly tenantId: string;
    readonly issueId: string;
    readonly justification: string;
    readonly actorId: string;
    readonly ip: string;
    readonly requestId: string;
    readonly correlationId: string;
    readonly now?: Date | undefined;
  },
): Promise<ReconciliationIssueView> {
  const justification = input.justification.trim();
  if (justification.length < 10) throw new AppError('payments.justification_required', 422);
  const now = input.now ?? new Date();

  await db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom('payments_reconciliation_issue')
      .select(['id', 'state', 'kind'])
      .where('id', '=', input.issueId)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new AppError('payments.not_found', 404);
    if (row.state !== 'open') throw new AppError('payments.reconciliation_issue_closed', 409);
    await trx
      .updateTable('payments_reconciliation_issue')
      .set({ state: 'closed', justification, closed_at: now, closed_by: input.actorId })
      .where('id', '=', input.issueId)
      .execute();
    await record(trx as never, PAYMENTS_DOMAIN, {
      category: 'financial',
      action: 'payments.reconciliation.close',
      result: 'allowed',
      actor: { id: input.actorId, profile: 'finance_ops' },
      tenantId: input.tenantId,
      target: { type: 'payments_reconciliation_issue', id: input.issueId },
      justification,
      ip: input.ip,
      requestId: input.requestId,
      correlationId: input.correlationId,
      idempotencyKey: `reconciliation-close:${input.issueId}:${randomUUID()}`,
      details: { kind: row.kind },
      occurredAt: now,
    });
  });

  const [view] = (await listReconciliationIssues(db, { state: 'closed', limit: 1000 })).filter(
    (i) => i.issue_id === input.issueId,
  );
  return view!;
}

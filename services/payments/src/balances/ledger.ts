import { randomUUID } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import { enqueue } from '@koovela/platform-outbox';
import { sql, type Kysely, type Transaction } from 'kysely';

/**
 * Livro de saldos de sessões (spec 012 US8, T055/T056; research R6; REQ-PAG-060 a 062).
 *
 * Cada operação trava a conta (`SELECT … FOR UPDATE`), grava o lançamento append-only e atualiza o saldo
 * materializado na mesma transação. `balance` é o que ainda pode ser usado (comprado − consumido −
 * vencido − devolvido em dinheiro); `reserved` é a parte presa a agendamentos futuros. Disponível =
 * `balance − reserved`, nunca negativo (CHECK no banco e regra aqui).
 *
 * Idempotência: um único lançamento por conta, tipo e agendamento (`ux_balance_entry_op`). Repetir a
 * mesma operação do mesmo agendamento devolve o estado atual sem novo efeito (reprocessamento).
 */
export type BalanceOp = 'reserve' | 'consume' | 'release';
export type BalanceEntryType = BalanceOp | 'credit' | 'expire' | 'refund' | 'adjust';

const PAYMENTS_DOMAIN = 'payments';
const PAYMENTS_EXCHANGE = 'payments.events';
const MAX_REASON_LEN = 64;

export interface BalanceAccountRow {
  readonly account_id: string;
  readonly consumer_id: string;
  readonly business_id: string;
  readonly product_kind: 'session_package';
  readonly package_version_id: string;
  readonly scope_branch_id: string | null;
  readonly purchase_payment_id: string | null;
  readonly expires_at: Date | null;
  readonly balance: number;
  readonly reserved: number;
  readonly expiring_notified_for: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export interface BalanceState {
  readonly account_id: string;
  readonly balance: number;
  readonly reserved: number;
  readonly available: number;
  readonly expires_at: string | null;
  /** Total de sessões já consumidas (soma dos lançamentos `consume`). */
  readonly used?: number | undefined;
  /** Nome congelado do pacote no momento da compra (T058/T079). */
  readonly package_name?: string | null | undefined;
  /** Versão do pacote da conta: a 009 confere se cobre o serviço do agendamento (T057). */
  readonly package_version_id?: string | undefined;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Trx = Transaction<any>;

function isMissingTableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; errno?: unknown; cause?: unknown };
  if (rec.code === 'ER_NO_SUCH_TABLE' || rec.errno === 1146) return true;
  if (rec.cause && rec.cause !== err) return isMissingTableError(rec.cause);
  return false;
}

const stateOf = (
  a: Pick<BalanceAccountRow, 'account_id' | 'balance' | 'reserved' | 'expires_at'> & { readonly package_version_id?: string | undefined },
): BalanceState => ({
  account_id: a.account_id,
  balance: Number(a.balance),
  reserved: Number(a.reserved),
  available: Number(a.balance) - Number(a.reserved),
  expires_at: a.expires_at ? new Date(a.expires_at).toISOString() : null,
  ...(a.package_version_id ? { package_version_id: a.package_version_id } : {}),
});

async function lockAccount(trx: Trx, accountId: string): Promise<BalanceAccountRow> {
  const row = (await trx.selectFrom('payments_balance_account').selectAll().where('account_id', '=', accountId).forUpdate().executeTakeFirst()) as
    | BalanceAccountRow
    | undefined;
  if (!row) throw new AppError('payments.balance_not_found', 404);
  return row;
}

async function hasEntry(trx: Trx, accountId: string, type: BalanceEntryType, appointmentId: string): Promise<boolean> {
  const e = await trx
    .selectFrom('payments_balance_entry')
    .select('entry_id')
    .where('account_id', '=', accountId)
    .where('type', '=', type)
    .where('appointment_id', '=', appointmentId)
    .executeTakeFirst();
  return Boolean(e);
}

async function writeEntry(
  trx: Trx,
  input: { accountId: string; type: BalanceEntryType; quantity: number; appointmentId?: string | null; reason?: string | null; now: Date },
): Promise<void> {
  await trx
    .insertInto('payments_balance_entry')
    .values({
      entry_id: randomUUID(),
      account_id: input.accountId,
      type: input.type,
      quantity: input.quantity,
      appointment_id: input.appointmentId ?? null,
      occurred_at: input.now,
      reason: input.reason ?? null,
    })
    .execute();
}

async function setBalance(trx: Trx, accountId: string, balance: number, reserved: number, now: Date): Promise<void> {
  await trx.updateTable('payments_balance_account').set({ balance, reserved, updated_at: now }).where('account_id', '=', accountId).execute();
}

interface BalanceChangedEventInput {
  readonly tenantId?: string | undefined;
  readonly accountId: string;
  readonly consumerId: string;
  readonly businessId: string;
  readonly entryType: BalanceEntryType;
  readonly quantity: number;
  readonly balance: number;
  readonly reserved: number;
  readonly expiresAt: Date | null;
  readonly appointmentId?: string | null | undefined;
  readonly actor: { readonly type: 'system' | 'user'; readonly id: string };
  readonly correlationId?: string | undefined;
  readonly now: Date;
}

/**
 * Publica `payments.balance.changed.v1` na mesma transação do movimento do livro (T055; sem PII).
 * Em chamadas legadas sem `tenantId`, não emite para evitar envelope com `tenant_id` inválido.
 * Tolera apenas `ER_NO_SUCH_TABLE` em bancos isolados sem `payments_outbox`.
 */
async function emitBalanceChanged(trx: Trx, input: BalanceChangedEventInput): Promise<void> {
  const tenantId = input.tenantId?.trim();
  if (!tenantId) return;

  try {
    await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
      event_id: randomUUID(),
      event_type: 'payments.balance.changed.v1',
      version: 1,
      tenant_id: tenantId,
      occurred_at: input.now.toISOString(),
      actor: input.actor,
      correlation_id: input.correlationId ?? randomUUID(),
      data: {
        account_id: input.accountId,
        consumer_id: input.consumerId,
        business_id: input.businessId,
        entry_type: input.entryType,
        type: input.entryType,
        quantity: input.quantity,
        balance: input.balance,
        reserved: input.reserved,
        available: input.balance - input.reserved,
        expires_at: input.expiresAt ? new Date(input.expiresAt).toISOString() : null,
        ...(input.appointmentId ? { appointment_id: input.appointmentId } : {}),
      },
    });
  } catch (err) {
    if (isMissingTableError(err)) return;
    throw err;
  }
}

export interface BalanceOpMeta {
  readonly tenantId?: string | undefined;
  readonly actorId?: string | undefined;
  readonly correlationId?: string | undefined;
}

export interface BalanceOpInput {
  readonly accountId: string;
  readonly op: BalanceOp;
  readonly appointmentId: string;
  /** Filial do agendamento: conta com `scope_branch_id` só serve nela (REQ-PAG-062). */
  readonly branchId?: string | undefined;
  /** Dono do agendamento: conta de outro consumidor responde como inexistente (isolamento entre consumidores). */
  readonly consumerId?: string | undefined;
  readonly now?: Date | undefined;
}

/**
 * Contratos para a 009 (T056; REQ-PAG-061):
 * - `reserve`: prende uma sessão do disponível; vencida, de outra filial ou sem disponível → 409;
 * - `consume`: o atendimento usou a sessão reservada (sai do saldo);
 * - `release`: a reserva volta ao disponível (cancelamento, remarcação).
 * `consume` e `release` exigem a reserva do mesmo agendamento e são exclusivos entre si.
 */
export async function applyBalanceOp(db: Db, input: BalanceOpInput, meta?: BalanceOpMeta): Promise<BalanceState> {
  const now = input.now ?? new Date();
  const actor = meta?.actorId ? { type: 'user' as const, id: meta.actorId } : { type: 'system' as const, id: 'scheduling' };
  return db.transaction().execute(async (trx) => {
    const acc = await lockAccount(trx, input.accountId);
    if (input.consumerId && acc.consumer_id !== input.consumerId) throw new AppError('payments.balance_not_found', 404);
    if (await hasEntry(trx, acc.account_id, input.op, input.appointmentId)) return stateOf(acc);
    const balance = Number(acc.balance);
    const reserved = Number(acc.reserved);

    if (input.op === 'reserve') {
      if (acc.expires_at && new Date(acc.expires_at).getTime() <= now.getTime()) throw new AppError('payments.balance_expired', 409);
      if (acc.scope_branch_id && input.branchId && acc.scope_branch_id !== input.branchId) throw new AppError('payments.balance_wrong_branch', 409);
      if (balance - reserved < 1) throw new AppError('payments.insufficient_balance', 409);
      await writeEntry(trx, { accountId: acc.account_id, type: 'reserve', quantity: 1, appointmentId: input.appointmentId, now });
      await setBalance(trx, acc.account_id, balance, reserved + 1, now);
      await emitBalanceChanged(trx, {
        tenantId: meta?.tenantId,
        accountId: acc.account_id,
        consumerId: acc.consumer_id,
        businessId: acc.business_id,
        entryType: 'reserve',
        quantity: 1,
        balance,
        reserved: reserved + 1,
        expiresAt: acc.expires_at,
        appointmentId: input.appointmentId,
        actor,
        correlationId: meta?.correlationId,
        now,
      });
      return stateOf({ ...acc, reserved: reserved + 1 });
    }

    if (!(await hasEntry(trx, acc.account_id, 'reserve', input.appointmentId))) throw new AppError('payments.balance_not_reserved', 409);
    const other: BalanceOp = input.op === 'consume' ? 'release' : 'consume';
    if (await hasEntry(trx, acc.account_id, other, input.appointmentId)) throw new AppError('payments.balance_not_reserved', 409);
    await writeEntry(trx, { accountId: acc.account_id, type: input.op, quantity: 1, appointmentId: input.appointmentId, now });
    const next = input.op === 'consume' ? { balance: balance - 1, reserved: reserved - 1 } : { balance, reserved: reserved - 1 };
    await setBalance(trx, acc.account_id, next.balance, next.reserved, now);
    await emitBalanceChanged(trx, {
      tenantId: meta?.tenantId,
      accountId: acc.account_id,
      consumerId: acc.consumer_id,
      businessId: acc.business_id,
      entryType: input.op,
      quantity: 1,
      balance: next.balance,
      reserved: next.reserved,
      expiresAt: acc.expires_at,
      appointmentId: input.appointmentId,
      actor,
      correlationId: meta?.correlationId,
      now,
    });
    return stateOf({ ...acc, ...next });
  });
}

export interface CreditPackageInput {
  readonly tenantId?: string | undefined;
  readonly consumerId: string;
  readonly businessId: string;
  readonly packageVersionId: string;
  readonly sessions: number;
  readonly scopeBranchId: string | null;
  readonly expiresAt: Date | null;
  /** Pagamento aprovado da compra: o mesmo pagamento nunca credita duas vezes. */
  readonly purchasePaymentId: string;
  readonly actorId?: string | undefined;
  readonly correlationId?: string | undefined;
  readonly now?: Date | undefined;
}

/**
 * Abre a conta e credita as sessões do pacote comprado, com a versão congelada (T056; REQ-PAG-060).
 * O mesmo pagamento credita uma vez só: a corrida entre duas entregas cai na chave única
 * `ux_balance_purchase` e a perdedora devolve a conta já criada.
 */
export async function creditPackage(dbOrTrx: Db | Trx, input: CreditPackageInput): Promise<BalanceState> {
  if (!Number.isInteger(input.sessions) || input.sessions < 1) throw new AppError('payments.balance_invalid', 422);
  const now = input.now ?? new Date();
  const actor = input.actorId ? { type: 'user' as const, id: input.actorId } : { type: 'system' as const, id: 'payments' };
  const existing = async (): Promise<BalanceState | null> => {
    const row = (await dbOrTrx
      .selectFrom('payments_balance_account')
      .selectAll()
      .where('purchase_payment_id', '=', input.purchasePaymentId)
      .executeTakeFirst()) as BalanceAccountRow | undefined;
    return row ? stateOf(row) : null;
  };
  const found = await existing();
  if (found) return found;
  const accountId = randomUUID();
  const runCredit = async (trx: Trx): Promise<void> => {
    await trx
      .insertInto('payments_balance_account')
      .values({
        account_id: accountId,
        consumer_id: input.consumerId,
        business_id: input.businessId,
        product_kind: 'session_package',
        package_version_id: input.packageVersionId,
        scope_branch_id: input.scopeBranchId,
        purchase_payment_id: input.purchasePaymentId,
        expires_at: input.expiresAt,
        balance: input.sessions,
        reserved: 0,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await writeEntry(trx, { accountId, type: 'credit', quantity: input.sessions, reason: 'package_purchase', now });
    await emitBalanceChanged(trx, {
      tenantId: input.tenantId,
      accountId,
      consumerId: input.consumerId,
      businessId: input.businessId,
      entryType: 'credit',
      quantity: input.sessions,
      balance: input.sessions,
      reserved: 0,
      expiresAt: input.expiresAt,
      actor,
      correlationId: input.correlationId,
      now,
    });
  };
  const inTransaction = 'isTransaction' in dbOrTrx && dbOrTrx.isTransaction;
  try {
    if (inTransaction) {
      await runCredit(dbOrTrx as Trx);
    } else {
      await (dbOrTrx as Db).transaction().execute(runCredit);
    }
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== 'ER_DUP_ENTRY' && code !== 'ER_LOCK_DEADLOCK') throw err;
    const winner = await existing();
    if (!winner) throw err;
    return winner;
  }
  return { account_id: accountId, balance: input.sessions, reserved: 0, available: input.sessions, expires_at: input.expiresAt?.toISOString() ?? null };
}

export interface ExpireAccountMeta {
  readonly tenantId?: string | undefined;
  readonly correlationId?: string | undefined;
}

/**
 * Vence o que sobrou sem reserva depois de `expires_at` (REQ-CAT-046 da 006): as reservadas seguem até o
 * atendimento ou a liberação; uma reserva liberada depois do vencimento vence na rodada seguinte do job.
 */
export async function expireAccount(db: Db, accountId: string, now: Date = new Date(), meta?: ExpireAccountMeta): Promise<BalanceState> {
  return db.transaction().execute(async (trx) => {
    const acc = await lockAccount(trx, accountId);
    const free = Number(acc.balance) - Number(acc.reserved);
    if (!acc.expires_at || new Date(acc.expires_at).getTime() > now.getTime() || free <= 0) return stateOf(acc);
    const nextBalance = Number(acc.reserved);
    await writeEntry(trx, { accountId, type: 'expire', quantity: free, reason: 'expired', now });
    await setBalance(trx, accountId, nextBalance, nextBalance, now);
    await emitBalanceChanged(trx, {
      tenantId: meta?.tenantId,
      accountId,
      consumerId: acc.consumer_id,
      businessId: acc.business_id,
      entryType: 'expire',
      quantity: free,
      balance: nextBalance,
      reserved: nextBalance,
      expiresAt: acc.expires_at,
      actor: { type: 'system', id: 'balances-expiry-job' },
      correlationId: meta?.correlationId,
      now,
    });
    return stateOf({ ...acc, balance: nextBalance });
  });
}

export interface RefundSessionsInput {
  readonly tenantId?: string | undefined;
  readonly accountId: string;
  readonly quantity: number;
  readonly reason: string;
  readonly actorId?: string | undefined;
  readonly correlationId?: string | undefined;
  readonly now?: Date | undefined;
}

/** Devolução em dinheiro das sessões livres (estorno do pacote, US6): sai do saldo; reservadas ficam. */
export async function refundSessions(db: Db, input: RefundSessionsInput): Promise<BalanceState> {
  const now = input.now ?? new Date();
  const actor = input.actorId ? { type: 'user' as const, id: input.actorId } : { type: 'system' as const, id: 'payments-refund' };
  return db.transaction().execute(async (trx) => {
    const acc = await lockAccount(trx, input.accountId);
    const free = Number(acc.balance) - Number(acc.reserved);
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > free) throw new AppError('payments.insufficient_balance', 409);
    const nextBalance = Number(acc.balance) - input.quantity;
    await writeEntry(trx, { accountId: input.accountId, type: 'refund', quantity: input.quantity, reason: input.reason.slice(0, MAX_REASON_LEN), now });
    await setBalance(trx, input.accountId, nextBalance, Number(acc.reserved), now);
    await emitBalanceChanged(trx, {
      tenantId: input.tenantId,
      accountId: input.accountId,
      consumerId: acc.consumer_id,
      businessId: acc.business_id,
      entryType: 'refund',
      quantity: input.quantity,
      balance: nextBalance,
      reserved: Number(acc.reserved),
      expiresAt: acc.expires_at,
      actor,
      correlationId: input.correlationId,
      now,
    });
    return stateOf({ ...acc, balance: nextBalance });
  });
}

export interface AdjustBalanceInput {
  readonly tenantId?: string | undefined;
  readonly accountId: string;
  readonly delta: number;
  readonly reason: string;
  readonly actorId: string;
  readonly correlationId?: string | undefined;
  readonly now?: Date | undefined;
}

function formatAdjustReason(delta: number, reason: string): string {
  const prefix = delta > 0 ? `+${delta}: ` : `${delta}: `;
  return `${prefix}${reason.trim()}`.slice(0, MAX_REASON_LEN);
}

/**
 * Ajuste manual de sessões no livro-razão (T055): lança `type: 'adjust'` com `quantity = |delta|`
 * (respeitando `CHECK (quantity > 0)`), trava a conta `FOR UPDATE`, recusa resultado abaixo de zero
 * ou abaixo das sessões reservadas (`409 payments.insufficient_balance`) e publica
 * `payments.balance.changed.v1` na mesma transação.
 */
export async function adjustBalance(db: Db, input: AdjustBalanceInput): Promise<BalanceState> {
  const trimmedReason = input.reason?.trim() ?? '';
  const trimmedActor = input.actorId?.trim() ?? '';
  if (!Number.isInteger(input.delta) || input.delta === 0 || trimmedReason.length === 0 || trimmedActor.length === 0) {
    throw new AppError('payments.balance_invalid', 422);
  }
  const now = input.now ?? new Date();
  return db.transaction().execute(async (trx) => {
    const acc = await lockAccount(trx, input.accountId);
    const balance = Number(acc.balance);
    const reserved = Number(acc.reserved);
    const nextBalance = balance + input.delta;
    if (nextBalance < 0 || nextBalance < reserved) {
      throw new AppError('payments.insufficient_balance', 409);
    }
    await writeEntry(trx, {
      accountId: acc.account_id,
      type: 'adjust',
      quantity: Math.abs(input.delta),
      reason: formatAdjustReason(input.delta, trimmedReason),
      now,
    });
    await setBalance(trx, acc.account_id, nextBalance, reserved, now);
    await emitBalanceChanged(trx, {
      tenantId: input.tenantId,
      accountId: acc.account_id,
      consumerId: acc.consumer_id,
      businessId: acc.business_id,
      entryType: 'adjust',
      quantity: input.delta,
      balance: nextBalance,
      reserved,
      expiresAt: acc.expires_at,
      actor: { type: 'user', id: trimmedActor },
      correlationId: input.correlationId,
      now,
    });
    return stateOf({ ...acc, balance: nextBalance });
  });
}

/** Saldos do consumidor no estabelecimento (`listMyBalances`). */
export async function listConsumerBalances(
  db: Db,
  consumerId: string,
): Promise<(BalanceState & { used: number; package_version_id: string; scope_branch_id: string | null })[]> {
  const rows = (await db.selectFrom('payments_balance_account').selectAll().where('consumer_id', '=', consumerId).orderBy('created_at', 'desc').execute()) as BalanceAccountRow[];
  if (rows.length === 0) return [];

  const accountIds = rows.map((r) => r.account_id);
  const usedRows = await db
    .selectFrom('payments_balance_entry')
    .select(['account_id', sql<string>`COALESCE(SUM(quantity), 0)`.as('used_total')])
    .where('account_id', 'in', accountIds)
    .where('type', '=', 'consume')
    .groupBy('account_id')
    .execute();
  const usedByAccount = new Map<string, number>();
  for (const u of usedRows) {
    usedByAccount.set(String(u.account_id), Number(u.used_total));
  }

  const purchaseIds = rows
    .map((r) => r.purchase_payment_id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  const packageNames = new Map<string, string>();
  if (purchaseIds.length > 0) {
    try {
      const purchases = await db
        .selectFrom('payments_package_purchase')
        .select(['payment_id', 'package_name'])
        .where('payment_id', 'in', purchaseIds)
        .execute();
      for (const p of purchases) {
        if (typeof p.package_name === 'string' && p.package_name.length > 0) {
          packageNames.set(String(p.payment_id), p.package_name);
        }
      }
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
    }
  }

  return rows.map((r) => {
    const packageName = r.purchase_payment_id ? packageNames.get(r.purchase_payment_id) : undefined;
    return {
      ...stateOf(r),
      used: usedByAccount.get(r.account_id) ?? 0,
      ...(packageName !== undefined ? { package_name: packageName } : {}),
      package_version_id: r.package_version_id,
      scope_branch_id: r.scope_branch_id,
    };
  });
}

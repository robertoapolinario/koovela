import { randomUUID } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import type { Kysely, Transaction } from 'kysely';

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
  /** Versão do pacote da conta: a 009 confere se cobre o serviço do agendamento (T057). */
  readonly package_version_id?: string | undefined;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Trx = Transaction<any>;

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
export async function applyBalanceOp(db: Db, input: BalanceOpInput): Promise<BalanceState> {
  const now = input.now ?? new Date();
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
      return stateOf({ ...acc, reserved: reserved + 1 });
    }

    if (!(await hasEntry(trx, acc.account_id, 'reserve', input.appointmentId))) throw new AppError('payments.balance_not_reserved', 409);
    const other: BalanceOp = input.op === 'consume' ? 'release' : 'consume';
    if (await hasEntry(trx, acc.account_id, other, input.appointmentId)) throw new AppError('payments.balance_not_reserved', 409);
    await writeEntry(trx, { accountId: acc.account_id, type: input.op, quantity: 1, appointmentId: input.appointmentId, now });
    const next = input.op === 'consume' ? { balance: balance - 1, reserved: reserved - 1 } : { balance, reserved: reserved - 1 };
    await setBalance(trx, acc.account_id, next.balance, next.reserved, now);
    return stateOf({ ...acc, ...next });
  });
}

export interface CreditPackageInput {
  readonly consumerId: string;
  readonly businessId: string;
  readonly packageVersionId: string;
  readonly sessions: number;
  readonly scopeBranchId: string | null;
  readonly expiresAt: Date | null;
  /** Pagamento aprovado da compra: o mesmo pagamento nunca credita duas vezes. */
  readonly purchasePaymentId: string;
  readonly now?: Date | undefined;
}

/**
 * Abre a conta e credita as sessões do pacote comprado, com a versão congelada (T056; REQ-PAG-060).
 * O mesmo pagamento credita uma vez só: a corrida entre duas entregas cai na chave única
 * `ux_balance_purchase` e a perdedora devolve a conta já criada.
 */
export async function creditPackage(db: Db, input: CreditPackageInput): Promise<BalanceState> {
  if (!Number.isInteger(input.sessions) || input.sessions < 1) throw new AppError('payments.balance_invalid', 422);
  const now = input.now ?? new Date();
  const existing = async (): Promise<BalanceState | null> => {
    const row = (await db.selectFrom('payments_balance_account').selectAll().where('purchase_payment_id', '=', input.purchasePaymentId).executeTakeFirst()) as
      | BalanceAccountRow
      | undefined;
    return row ? stateOf(row) : null;
  };
  const found = await existing();
  if (found) return found;
  const accountId = randomUUID();
  try {
    await db.transaction().execute(async (trx) => {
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
    });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== 'ER_DUP_ENTRY' && code !== 'ER_LOCK_DEADLOCK') throw err;
    const winner = await existing();
    if (!winner) throw err;
    return winner;
  }
  return { account_id: accountId, balance: input.sessions, reserved: 0, available: input.sessions, expires_at: input.expiresAt?.toISOString() ?? null };
}

/**
 * Vence o que sobrou sem reserva depois de `expires_at` (REQ-CAT-046 da 006): as reservadas seguem até o
 * atendimento ou a liberação; uma reserva liberada depois do vencimento vence na rodada seguinte do job.
 */
export async function expireAccount(db: Db, accountId: string, now: Date = new Date()): Promise<BalanceState> {
  return db.transaction().execute(async (trx) => {
    const acc = await lockAccount(trx, accountId);
    const free = Number(acc.balance) - Number(acc.reserved);
    if (!acc.expires_at || new Date(acc.expires_at).getTime() > now.getTime() || free <= 0) return stateOf(acc);
    await writeEntry(trx, { accountId, type: 'expire', quantity: free, reason: 'expired', now });
    await setBalance(trx, accountId, Number(acc.reserved), Number(acc.reserved), now);
    return stateOf({ ...acc, balance: Number(acc.reserved) });
  });
}

/** Devolução em dinheiro das sessões livres (estorno do pacote, US6): sai do saldo; reservadas ficam. */
export async function refundSessions(db: Db, input: { accountId: string; quantity: number; reason: string; now?: Date }): Promise<BalanceState> {
  const now = input.now ?? new Date();
  return db.transaction().execute(async (trx) => {
    const acc = await lockAccount(trx, input.accountId);
    const free = Number(acc.balance) - Number(acc.reserved);
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > free) throw new AppError('payments.insufficient_balance', 409);
    await writeEntry(trx, { accountId: input.accountId, type: 'refund', quantity: input.quantity, reason: input.reason, now });
    await setBalance(trx, input.accountId, Number(acc.balance) - input.quantity, Number(acc.reserved), now);
    return stateOf({ ...acc, balance: Number(acc.balance) - input.quantity });
  });
}

/** Saldos do consumidor no estabelecimento (`listMyBalances`). */
export async function listConsumerBalances(db: Db, consumerId: string): Promise<(BalanceState & { package_version_id: string; scope_branch_id: string | null })[]> {
  const rows = (await db.selectFrom('payments_balance_account').selectAll().where('consumer_id', '=', consumerId).orderBy('created_at', 'desc').execute()) as BalanceAccountRow[];
  return rows.map((r) => ({ ...stateOf(r), package_version_id: r.package_version_id, scope_branch_id: r.scope_branch_id }));
}

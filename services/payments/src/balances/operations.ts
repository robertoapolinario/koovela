import type { Kysely } from 'kysely';
import {
  adjustBalance,
  applyBalanceOp,
  expireAccount,
  refundSessions,
  type AdjustBalanceInput,
  type BalanceOpInput,
  type BalanceOpMeta,
  type BalanceState,
  type ExpireAccountMeta,
  type RefundSessionsInput,
} from './ledger.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = Kysely<any>;

export interface SingleBalanceOpInput extends Omit<BalanceOpInput, 'op'>, BalanceOpMeta {}

function splitOpMeta(input: SingleBalanceOpInput): { op: Omit<BalanceOpInput, 'op'>; meta: BalanceOpMeta } {
  const { tenantId, actorId, correlationId, ...op } = input;
  return { op, meta: { tenantId, actorId, correlationId } };
}

/**
 * Operações do livro-razão de saldos (spec 012 US8, T056; REQ-PAG-060/061/062):
 * ponto único para `reserve`, `consume`, `release`, `expire`, `refund` e `adjust`.
 */
export function reserve(db: Db, input: SingleBalanceOpInput): Promise<BalanceState> {
  const { op, meta } = splitOpMeta(input);
  return applyBalanceOp(db, { ...op, op: 'reserve' }, meta);
}

export function consume(db: Db, input: SingleBalanceOpInput): Promise<BalanceState> {
  const { op, meta } = splitOpMeta(input);
  return applyBalanceOp(db, { ...op, op: 'consume' }, meta);
}

export function release(db: Db, input: SingleBalanceOpInput): Promise<BalanceState> {
  const { op, meta } = splitOpMeta(input);
  return applyBalanceOp(db, { ...op, op: 'release' }, meta);
}

export function expire(
  db: Db,
  accountId: string,
  now?: Date,
  meta?: ExpireAccountMeta,
): Promise<BalanceState> {
  return expireAccount(db, accountId, now, meta);
}

export function refund(db: Db, input: RefundSessionsInput): Promise<BalanceState> {
  return refundSessions(db, input);
}

export function adjust(db: Db, input: AdjustBalanceInput): Promise<BalanceState> {
  return adjustBalance(db, input);
}

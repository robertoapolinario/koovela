import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as up0001 } from '../../migrations/0001_tenant.ts';
import { up as up0011 } from '../../migrations/0011_drop_unused_balance_tables.ts';
import { up as up0012 } from '../../migrations/0012_balance_ledger.ts';
import { applyBalanceOp, creditPackage, expireAccount, listConsumerBalances, refundSessions } from './ledger.ts';

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' });
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_balances').execute(root);
  await root.destroy();
  db = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' }, 'test_balances', 25) as never;
  await up0001(db as never);
  await up0011(db as never);
  await up0012(db as never);
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

const NOW = new Date('2026-12-17T12:00:00.000Z');
const BRANCH = randomUUID();

const credit = (sessions: number, extra: { scopeBranchId?: string | null; expiresAt?: Date | null } = {}) =>
  creditPackage(db, {
    consumerId: randomUUID(),
    businessId: randomUUID(),
    packageVersionId: randomUUID(),
    sessions,
    scopeBranchId: extra.scopeBranchId ?? null,
    expiresAt: extra.expiresAt ?? null,
    purchasePaymentId: `pay_${randomUUID()}`,
    now: NOW,
  });

const entries = async (accountId: string) =>
  (await db.selectFrom('payments_balance_entry').select(['type', 'quantity']).where('account_id', '=', accountId).execute()).map((e) => `${e.type}:${e.quantity}`);

describe('livro de saldos (T053, portão de merge; REQ-PAG-061, SC-004)', () => {
  it('saldo 1 com 20 reservas simultâneas: 1 sucesso e o saldo nunca fica negativo', async () => {
    const acc = await credit(1);
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => applyBalanceOp(db, { accountId: acc.account_id, op: 'reserve', appointmentId: randomUUID(), now: NOW })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(refused).toHaveLength(19);
    expect(refused.every((r) => (r.reason as { code?: string }).code === 'payments.insufficient_balance')).toBe(true);
    const row = await db.selectFrom('payments_balance_account').select(['balance', 'reserved']).where('account_id', '=', acc.account_id).executeTakeFirstOrThrow();
    expect({ balance: Number(row.balance), reserved: Number(row.reserved) }).toEqual({ balance: 1, reserved: 1 });
  });

  it('5 sessões: 5 reservas simultâneas mais uma (a sexta é recusada), cancelar devolve e consumir sai do saldo', async () => {
    const acc = await credit(5);
    const appts = Array.from({ length: 6 }, () => randomUUID());
    const results = await Promise.allSettled(appts.map((a) => applyBalanceOp(db, { accountId: acc.account_id, op: 'reserve', appointmentId: a, now: NOW })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    const reservedAppts = appts.filter((_, i) => results[i]!.status === 'fulfilled');

    const released = await applyBalanceOp(db, { accountId: acc.account_id, op: 'release', appointmentId: reservedAppts[0]!, now: NOW });
    expect(released).toMatchObject({ balance: 5, reserved: 4, available: 1 });
    const consumed = await applyBalanceOp(db, { accountId: acc.account_id, op: 'consume', appointmentId: reservedAppts[1]!, now: NOW });
    expect(consumed).toMatchObject({ balance: 4, reserved: 3, available: 1 });
    // liberada não pode ser consumida, e vice-versa
    await expect(applyBalanceOp(db, { accountId: acc.account_id, op: 'consume', appointmentId: reservedAppts[0]!, now: NOW })).rejects.toMatchObject({ code: 'payments.balance_not_reserved' });
    await expect(applyBalanceOp(db, { accountId: acc.account_id, op: 'release', appointmentId: randomUUID(), now: NOW })).rejects.toMatchObject({ code: 'payments.balance_not_reserved' });
  });

  it('reprocessar a mesma operação do mesmo agendamento não muda o saldo nem grava outro lançamento', async () => {
    const acc = await credit(2);
    const appt = randomUUID();
    await Promise.all(Array.from({ length: 5 }, () => applyBalanceOp(db, { accountId: acc.account_id, op: 'reserve', appointmentId: appt, now: NOW }).catch(() => null)));
    await applyBalanceOp(db, { accountId: acc.account_id, op: 'consume', appointmentId: appt, now: NOW });
    const again = await applyBalanceOp(db, { accountId: acc.account_id, op: 'consume', appointmentId: appt, now: NOW });
    expect(again).toMatchObject({ balance: 1, reserved: 0 });
    expect((await entries(acc.account_id)).sort()).toEqual(['consume:1', 'credit:2', 'reserve:1']);
  });

  it('a mesma compra credita uma vez só; lançamentos não mudam nem somem', async () => {
    const payment = `pay_${randomUUID()}`;
    const input = { consumerId: randomUUID(), businessId: randomUUID(), packageVersionId: randomUUID(), sessions: 3, scopeBranchId: null, expiresAt: null, purchasePaymentId: payment, now: NOW };
    const [a, b, c] = await Promise.all([creditPackage(db, input), creditPackage(db, input), creditPackage(db, input)]);
    expect(c.account_id).toBe(a.account_id);
    expect(a.account_id).toBe(b.account_id);
    expect(await db.selectFrom('payments_balance_account').select('account_id').where('purchase_payment_id', '=', payment).execute()).toHaveLength(1);
    await expect(db.updateTable('payments_balance_account').set({ balance: -1 }).where('account_id', '=', a.account_id).execute()).rejects.toThrow();
  });

  it('pacote de uma filial só serve nela; vencido não reserva e vence o que não está reservado', async () => {
    const scoped = await credit(2, { scopeBranchId: BRANCH });
    await expect(applyBalanceOp(db, { accountId: scoped.account_id, op: 'reserve', appointmentId: randomUUID(), branchId: randomUUID(), now: NOW })).rejects.toMatchObject({ code: 'payments.balance_wrong_branch' });
    await applyBalanceOp(db, { accountId: scoped.account_id, op: 'reserve', appointmentId: randomUUID(), branchId: BRANCH, now: NOW });

    const anywhere = await credit(3, { expiresAt: new Date('2026-12-20T00:00:00.000Z') });
    // com escopo em todas as filiais, qualquer filial serve (filial encerrada não trava o saldo)
    await applyBalanceOp(db, { accountId: anywhere.account_id, op: 'reserve', appointmentId: randomUUID(), branchId: randomUUID(), now: NOW });
    const later = new Date('2026-12-21T00:00:00.000Z');
    await expect(applyBalanceOp(db, { accountId: anywhere.account_id, op: 'reserve', appointmentId: randomUUID(), now: later })).rejects.toMatchObject({ code: 'payments.balance_expired' });
    expect(await expireAccount(db, anywhere.account_id, later)).toMatchObject({ balance: 1, reserved: 1, available: 0 });
    expect(await expireAccount(db, anywhere.account_id, later)).toMatchObject({ balance: 1, reserved: 1 });
  });

  it('devolução em dinheiro só das sessões livres', async () => {
    const acc = await credit(3);
    await applyBalanceOp(db, { accountId: acc.account_id, op: 'reserve', appointmentId: randomUUID(), now: NOW });
    await expect(refundSessions(db, { accountId: acc.account_id, quantity: 3, reason: 'package_refund', now: NOW })).rejects.toMatchObject({ code: 'payments.insufficient_balance' });
    expect(await refundSessions(db, { accountId: acc.account_id, quantity: 2, reason: 'package_refund', now: NOW })).toMatchObject({ balance: 1, reserved: 1, available: 0 });
    const consumer = (await db.selectFrom('payments_balance_account').select('consumer_id').where('account_id', '=', acc.account_id).executeTakeFirstOrThrow()).consumer_id as string;
    expect(await listConsumerBalances(db, consumer)).toEqual([expect.objectContaining({ account_id: acc.account_id, available: 0 })]);
  });
});

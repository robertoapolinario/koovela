import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as up0001 } from '../../migrations/0001_tenant.ts';
import { up as up0011 } from '../../migrations/0011_drop_unused_balance_tables.ts';
import { up as up0012 } from '../../migrations/0012_balance_ledger.ts';
import { applyBalanceOp, creditPackage } from './ledger.ts';

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' });
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_balance_owner').execute(root);
  await root.destroy();
  db = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' }, 'test_balance_owner', 5) as never;
  await up0001(db as never);
  await up0011(db as never);
  await up0012(db as never);
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

describe('dono da conta de sessões na operação da 009 (T057)', () => {
  it('conta de outro consumidor responde como inexistente e não reserva; o dono reserva', async () => {
    const owner = randomUUID();
    const acc = await creditPackage(db, {
      consumerId: owner,
      businessId: randomUUID(),
      packageVersionId: randomUUID(),
      sessions: 2,
      scopeBranchId: null,
      expiresAt: null,
      purchasePaymentId: `pay_${randomUUID()}`,
    });
    const appointmentId = randomUUID();

    await expect(
      applyBalanceOp(db, { accountId: acc.account_id, op: 'reserve', appointmentId, consumerId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'payments.balance_not_found', status: 404 });

    const reserved = await applyBalanceOp(db, { accountId: acc.account_id, op: 'reserve', appointmentId, consumerId: owner });
    expect(reserved).toMatchObject({ balance: 2, reserved: 1, available: 1 });
  });
});

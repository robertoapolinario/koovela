import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as up0001 } from '../../migrations/0001_tenant.ts';
import { up as up0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as up0011 } from '../../migrations/0011_drop_unused_balance_tables.ts';
import { up as up0012 } from '../../migrations/0012_balance_ledger.ts';
import { expireOverdueBalances, notifyExpiringSoon } from './expiring-soon-job.ts';
import { applyBalanceOp, creditPackage } from './ledger.ts';

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;
const TENANT = '01900000-0000-7000-8000-000000000001';

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' });
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_expiring').execute(root);
  await root.destroy();
  db = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' }, 'test_expiring', 4) as never;
  for (const up of [up0001, up0004, up0011, up0012]) await up(db as never);
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

const NOW = new Date('2026-12-17T12:00:00.000Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
const credit = (sessions: number, expiresAt: Date | null) =>
  creditPackage(db, {
    consumerId: randomUUID(),
    businessId: randomUUID(),
    packageVersionId: randomUUID(),
    sessions,
    scopeBranchId: null,
    expiresAt,
    purchasePaymentId: `pay_${randomUUID()}`,
    now: NOW,
  });
const outbox = async (accountId: string) =>
  (await db.selectFrom('payments_outbox').select(['event_type', 'payload']).execute())
    .map((r) => ({ type: r.event_type as string, payload: (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { tenant_id: string; data: Record<string, unknown> } }))
    .filter((e) => e.payload.data?.account_id === accountId);

describe('sessões a vencer (T065; REQ-CAT-046)', () => {
  it('avisa uma vez por conta e data de vencimento, só com sessões restantes e dentro de 7 dias', async () => {
    const soon = await credit(3, day(5));
    const later = await credit(3, day(20));
    const none = await credit(1, day(3));
    await applyBalanceOp(db, { accountId: none.account_id, op: 'reserve', appointmentId: randomUUID(), now: NOW });
    await applyBalanceOp(db, { accountId: none.account_id, op: 'consume', appointmentId: (await db.selectFrom('payments_balance_entry').select('appointment_id').where('account_id', '=', none.account_id).where('type', '=', 'reserve').executeTakeFirstOrThrow()).appointment_id, now: NOW });

    await notifyExpiringSoon(db, { tenantId: TENANT, now: NOW });
    await notifyExpiringSoon(db, { tenantId: TENANT, now: day(1) });

    const events = await outbox(soon.account_id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'payments.balance.expiring_soon.v1',
      payload: { tenant_id: TENANT, data: { account_id: soon.account_id, remaining: 3, expires_at: day(5).toISOString() } },
    });
    expect(await outbox(later.account_id)).toHaveLength(0);
    expect(await outbox(none.account_id)).toHaveLength(0);

    // nova validade gera novo aviso
    await db.updateTable('payments_balance_account').set({ expires_at: day(6) }).where('account_id', '=', soon.account_id).execute();
    await notifyExpiringSoon(db, { tenantId: TENANT, now: day(1) });
    expect(await outbox(soon.account_id)).toHaveLength(2);
  });

  it('sessões vencidas não são reservadas e o job vence as livres', async () => {
    const acc = await credit(2, day(2));
    await applyBalanceOp(db, { accountId: acc.account_id, op: 'reserve', appointmentId: randomUUID(), now: NOW });
    await expect(applyBalanceOp(db, { accountId: acc.account_id, op: 'reserve', appointmentId: randomUUID(), now: day(3) })).rejects.toMatchObject({ code: 'payments.balance_expired' });
    expect(await expireOverdueBalances(db, day(3))).toBeGreaterThanOrEqual(1);
    const row = await db.selectFrom('payments_balance_account').select(['balance', 'reserved']).where('account_id', '=', acc.account_id).executeTakeFirstOrThrow();
    expect({ balance: Number(row.balance), reserved: Number(row.reserved) }).toEqual({ balance: 1, reserved: 1 });
  });
});

import { randomUUID } from 'node:crypto';
import {
  applyPending,
  checkMigration,
  db as openMigrationDb,
  loadDomainMigrations,
  rollbackLast,
  type LoadedMigration,
} from '@koovela/migrations';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { fileURLToPath } from 'node:url';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  down as down0021,
  phase as phase0021,
  space as space0021,
  up as up0021,
} from '../../migrations/0021_migrate_payment_appointment_ref.ts';
import {
  down as down0022,
  phase as phase0022,
  space as space0022,
  up as up0022,
} from '../../migrations/0022_migrate_payee_owner_id.ts';

const SCHEMA = 'test_migrate_0014_0017';
const SERVICES_DIR = fileURLToPath(new URL('../../../', import.meta.url));

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;
let tenantMigrations: LoadedMigration[];
let conn: { host: string; port: number; user: string; password: string };

beforeAll(async () => {
  mysql = await startMysql();
  conn = {
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  };
  const root = openMigrationDb(conn);
  await sql`CREATE DATABASE IF NOT EXISTS ${sql.id(SCHEMA)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`.execute(
    root,
  );
  await root.destroy();
  db = openMigrationDb(conn, SCHEMA) as never;

  const allPayments = await loadDomainMigrations(SERVICES_DIR, 'payments');
  tenantMigrations = allPayments.filter((m) => m.space === 'tenant');
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

function makeId26(prefix: string, seq: number): string {
  return `${prefix}_${String(seq).padStart(26 - prefix.length - 1, '0')}`;
}

describe('migrações migrate 0021 (appointment_ref) e 0022 (owner_id)', () => {
  it('declaram phase=migrate, space=tenant e passam no checkMigration sem violações', async () => {
    expect(phase0021).toBe('migrate');
    expect(space0021).toBe('tenant');
    expect(phase0022).toBe('migrate');
    expect(space0022).toBe('tenant');

    const m21 = tenantMigrations.find((m) => m.version === 21);
    const m22 = tenantMigrations.find((m) => m.version === 22);
    expect(m21).toBeDefined();
    expect(m22).toBeDefined();

    expect(await checkMigration(m21!)).toEqual([]);
    expect(await checkMigration(m22!)).toEqual([]);
    const addedAfter20 = tenantMigrations.filter((m) => m.version > 20);
    expect(addedAfter20.map((m) => [m.version, m.phase, m.space])).toEqual([
      [21, 'migrate', 'tenant'],
      [22, 'migrate', 'tenant'],
      [24, 'expand', 'tenant'],
    ]);
  });

  it('preenche apenas NULL legados, preserva valores já preenchidos, mantém ambos NULL e é idempotente com down no-op', async () => {
    const upTo20 = tenantMigrations.filter((m) => m.version <= 20);
    await applyPending(conn, SCHEMA, upTo20);

    const legacyPayId = makeId26('pay', 1);
    const filledPayId = makeId26('pay', 2);
    const bothNullPayId = makeId26('pay', 3);
    const legacyApptId = makeId26('apt', 1);
    const oldApptId = makeId26('apt', 2);
    const existingApptRef = randomUUID();

    await db
      .insertInto('payments_payment')
      .values([
        {
          id: legacyPayId,
          appointment_id: legacyApptId,
          appointment_ref: null,
          kind: 'full',
          method: 'pix',
          state: 'approved',
          amount_cents: '1000',
          idempotency_key: `idem_${legacyPayId}`,
        },
        {
          id: filledPayId,
          appointment_id: oldApptId,
          appointment_ref: existingApptRef,
          kind: 'full',
          method: 'pix',
          state: 'approved',
          amount_cents: '2000',
          idempotency_key: `idem_${filledPayId}`,
        },
        {
          id: bothNullPayId,
          appointment_id: null,
          appointment_ref: null,
          kind: 'full',
          method: 'pix',
          state: 'approved',
          amount_cents: '3000',
          idempotency_key: `idem_${bothNullPayId}`,
        },
      ])
      .execute();

    const legacyPayeeId = makeId26('pee', 1);
    const filledPayeeId = makeId26('pee', 2);
    const bothNullPayeeId = makeId26('pee', 3);
    const legacyOwnerRef = makeId26('biz', 1);
    const oldOwnerRef = makeId26('biz', 2);
    const existingOwnerId = randomUUID();

    await db
      .insertInto('payments_payee')
      .values([
        {
          id: legacyPayeeId,
          level: 'business',
          owner_ref: legacyOwnerRef,
          owner_id: null,
          state: 'active',
          holder_document: Buffer.from('doc-legacy'),
          bank_account: Buffer.from('bank-legacy'),
        },
        {
          id: filledPayeeId,
          level: 'business',
          owner_ref: oldOwnerRef,
          owner_id: existingOwnerId,
          state: 'active',
          holder_document: Buffer.from('doc-filled'),
          bank_account: Buffer.from('bank-filled'),
        },
        {
          id: bothNullPayeeId,
          level: 'business',
          owner_ref: null,
          owner_id: null,
          state: 'active',
          holder_document: Buffer.from('doc-null'),
          bank_account: Buffer.from('bank-null'),
        },
      ])
      .execute();

    const upTo22 = tenantMigrations.filter((m) => m.version <= 22);
    const applied = await applyPending(conn, SCHEMA, upTo22);
    expect(applied.map((m) => m.version)).toEqual([21, 22]);

    const assertExpectedRows = async () => {
      const payments = await db
        .selectFrom('payments_payment')
        .select(['id', 'appointment_id', 'appointment_ref'])
        .where('id', 'in', [legacyPayId, filledPayId, bothNullPayId])
        .orderBy('id')
        .execute();
      expect(payments).toEqual([
        { id: legacyPayId, appointment_id: legacyApptId, appointment_ref: legacyApptId },
        { id: filledPayId, appointment_id: oldApptId, appointment_ref: existingApptRef },
        { id: bothNullPayId, appointment_id: null, appointment_ref: null },
      ]);

      const payees = await db
        .selectFrom('payments_payee')
        .select(['id', 'owner_ref', 'owner_id'])
        .where('id', 'in', [legacyPayeeId, filledPayeeId, bothNullPayeeId])
        .orderBy('id')
        .execute();
      expect(payees).toEqual([
        { id: legacyPayeeId, owner_ref: legacyOwnerRef, owner_id: legacyOwnerRef },
        { id: filledPayeeId, owner_ref: oldOwnerRef, owner_id: existingOwnerId },
        { id: bothNullPayeeId, owner_ref: null, owner_id: null },
      ]);
    };

    await assertExpectedRows();

    // Execução repetida direta de 0021 e 0022: totalmente idempotente.
    await up0021(db);
    await up0022(db);
    await assertExpectedRows();

    // `down` direto e via `rollbackLast`: no-op seguro (não apaga nem reverte valores).
    await down0022(db);
    await down0021(db);
    await assertExpectedRows();

    const reverted22 = await rollbackLast(conn, SCHEMA, 'payments', upTo22);
    const reverted21 = await rollbackLast(conn, SCHEMA, 'payments', upTo22);
    expect([reverted22?.version, reverted21?.version]).toEqual([22, 21]);
    await assertExpectedRows();

    // Reaplicar após rollback mantém os mesmos dados.
    const reapplied = await applyPending(conn, SCHEMA, upTo22);
    expect(reapplied.map((m) => m.version)).toEqual([21, 22]);
    await assertExpectedRows();
  });

  it('executa backfill em múltiplos lotes quando há mais de 1000 linhas legadas', async () => {
    const paymentBatch = Array.from({ length: 1005 }, (_, i) => {
      const id = makeId26('pbt', i + 1);
      return {
        id,
        appointment_id: makeId26('abt', i + 1),
        appointment_ref: null,
        kind: 'full',
        method: 'pix',
        state: 'approved',
        amount_cents: '1000',
        idempotency_key: `idem_${id}`,
      };
    });
    const payeeBatch = Array.from({ length: 1005 }, (_, i) => ({
      id: makeId26('ebt', i + 1),
      level: 'business',
      owner_ref: makeId26('obt', i + 1),
      owner_id: null,
      state: 'active',
      holder_document: Buffer.from('doc-batch'),
      bank_account: Buffer.from('bank-batch'),
    }));

    await db.insertInto('payments_payment').values(paymentBatch).execute();
    await db.insertInto('payments_payee').values(payeeBatch).execute();

    await up0021(db);
    await up0022(db);

    const remainingPayments = await sql<{ n: number }>`
      SELECT COUNT(*) AS n FROM payments_payment
      WHERE id LIKE 'pbt_%' AND appointment_ref IS NULL
    `.execute(db);
    const remainingPayees = await sql<{ n: number }>`
      SELECT COUNT(*) AS n FROM payments_payee
      WHERE id LIKE 'ebt_%' AND owner_id IS NULL
    `.execute(db);
    const mismatchedPayments = await sql<{ n: number }>`
      SELECT COUNT(*) AS n FROM payments_payment
      WHERE id LIKE 'pbt_%' AND appointment_ref <> appointment_id
    `.execute(db);
    const mismatchedPayees = await sql<{ n: number }>`
      SELECT COUNT(*) AS n FROM payments_payee
      WHERE id LIKE 'ebt_%' AND owner_id <> owner_ref
    `.execute(db);

    expect(Number(remainingPayments.rows[0]?.n)).toBe(0);
    expect(Number(remainingPayees.rows[0]?.n)).toBe(0);
    expect(Number(mismatchedPayments.rows[0]?.n)).toBe(0);
    expect(Number(mismatchedPayees.rows[0]?.n)).toBe(0);
  });
});

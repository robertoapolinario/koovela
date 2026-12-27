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
  down as down0023,
  phase as phase0023,
  space as space0023,
  up as up0023,
} from '../../migrations/0023_migrate_saved_card_consumer_ref.ts';

const SCHEMA = 'test_migrate_0013';
const SERVICES_DIR = fileURLToPath(new URL('../../../', import.meta.url));

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;
let platformMigrations: LoadedMigration[];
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
  platformMigrations = allPayments.filter((m) => m.space === 'koovela_platform');
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

function makeId26(prefix: string, seq: number): string {
  return `${prefix}_${String(seq).padStart(26 - prefix.length - 1, '0')}`;
}

describe('migração migrate 0023 (payments_saved_card.consumer_ref)', () => {
  it('declara phase=migrate, space=koovela_platform e passa no checkMigration sem violações', async () => {
    expect(phase0023).toBe('migrate');
    expect(space0023).toBe('koovela_platform');

    const m23 = platformMigrations.find((m) => m.version === 23);
    expect(m23).toBeDefined();
    expect(await checkMigration(m23!)).toEqual([]);

    const addedAfter13 = platformMigrations.filter((m) => m.version > 13);
    expect(addedAfter13.map((m) => [m.version, m.phase, m.space])).toEqual([
      [23, 'migrate', 'koovela_platform'],
    ]);
  });

  it('preenche apenas NULL legados, preserva valores já preenchidos, mantém ambos NULL e é idempotente com down no-op', async () => {
    const upTo13 = platformMigrations.filter((m) => m.version <= 13);
    await applyPending(conn, SCHEMA, upTo13);

    const legacyCardId = makeId26('crd', 1);
    const filledCardId = makeId26('crd', 2);
    const bothNullCardId = makeId26('crd', 3);
    const legacyConsumerId = makeId26('cns', 1);
    const oldConsumerId = makeId26('cns', 2);
    const existingConsumerRef = randomUUID();

    await db
      .insertInto('payments_saved_card')
      .values([
        {
          id: legacyCardId,
          consumer_id: legacyConsumerId,
          consumer_ref: null,
          psp_card_token: 'tok_legacy',
          brand: 'visa',
          last4: '4242',
          exp_month: 12,
          exp_year: 2030,
        },
        {
          id: filledCardId,
          consumer_id: oldConsumerId,
          consumer_ref: existingConsumerRef,
          psp_card_token: 'tok_filled',
          brand: 'mastercard',
          last4: '5555',
          exp_month: 11,
          exp_year: 2030,
        },
        {
          id: bothNullCardId,
          consumer_id: null,
          consumer_ref: null,
          psp_card_token: 'tok_null',
          brand: 'elo',
          last4: '1111',
          exp_month: 10,
          exp_year: 2030,
        },
      ])
      .execute();

    const upTo23 = platformMigrations.filter((m) => m.version <= 23);
    const applied = await applyPending(conn, SCHEMA, upTo23);
    expect(applied.map((m) => m.version)).toEqual([23]);

    const assertExpectedRows = async () => {
      const cards = await db
        .selectFrom('payments_saved_card')
        .select(['id', 'consumer_id', 'consumer_ref'])
        .where('id', 'in', [legacyCardId, filledCardId, bothNullCardId])
        .orderBy('id')
        .execute();
      expect(cards).toEqual([
        { id: legacyCardId, consumer_id: legacyConsumerId, consumer_ref: legacyConsumerId },
        { id: filledCardId, consumer_id: oldConsumerId, consumer_ref: existingConsumerRef },
        { id: bothNullCardId, consumer_id: null, consumer_ref: null },
      ]);
    };

    await assertExpectedRows();

    // Execução repetida direta de 0023: totalmente idempotente.
    await up0023(db);
    await assertExpectedRows();

    // `down` direto e via `rollbackLast`: no-op seguro (não apaga nem reverte valores).
    await down0023(db);
    await assertExpectedRows();

    const reverted23 = await rollbackLast(conn, SCHEMA, 'payments', upTo23);
    expect(reverted23?.version).toBe(23);
    await assertExpectedRows();

    // Reaplicar após rollback mantém os mesmos dados.
    const reapplied = await applyPending(conn, SCHEMA, upTo23);
    expect(reapplied.map((m) => m.version)).toEqual([23]);
    await assertExpectedRows();
  });

  it('executa backfill em múltiplos lotes quando há mais de 1000 linhas legadas', async () => {
    const cardBatch = Array.from({ length: 1005 }, (_, i) => {
      const id = makeId26('cbt', i + 1);
      return {
        id,
        consumer_id: makeId26('nbt', i + 1),
        consumer_ref: null,
        psp_card_token: `tok_${id}`,
        brand: 'visa',
        last4: '4242',
        exp_month: 12,
        exp_year: 2030,
      };
    });

    await db.insertInto('payments_saved_card').values(cardBatch).execute();

    await up0023(db);

    const remaining = await sql<{ n: number }>`
      SELECT COUNT(*) AS n FROM payments_saved_card
      WHERE id LIKE 'cbt_%' AND consumer_ref IS NULL
    `.execute(db);
    const mismatched = await sql<{ n: number }>`
      SELECT COUNT(*) AS n FROM payments_saved_card
      WHERE id LIKE 'cbt_%' AND consumer_ref <> consumer_id
    `.execute(db);

    expect(Number(remaining.rows[0]?.n)).toBe(0);
    expect(Number(mismatched.rows[0]?.n)).toBe(0);
  });
});

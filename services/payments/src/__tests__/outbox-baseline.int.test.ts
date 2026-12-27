import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  applyBaseline,
  applyPending,
  BASELINES_FILE,
  db as openMigrationDb,
  loadDomainMigrations,
  rollbackLast,
  type Baseline,
  type DbAccess,
} from '@koovela/migrations';
import { enqueue } from '@koovela/platform-outbox';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * O provisionamento cria o schema do negócio pela baseline, não pelas migrações (REQ-TEN-020). Estes
 * testes gravam eventos de pagamentos num schema criado assim, como num negócio novo.
 */
const SERVICES_DIR = fileURLToPath(new URL('../../../', import.meta.url));
const TENANT_ID = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e01';

let mysql: StartedMySqlContainer;
let access: DbAccess;
const open: Kysely<unknown>[] = [];

beforeAll(async () => {
  mysql = await startMysql();
  access = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
}, 120_000);

afterAll(async () => {
  await Promise.all(open.map((k) => k.destroy()));
  await mysql?.stop();
});

async function createSchema(name: string): Promise<Kysely<unknown>> {
  const root = openMigrationDb(access);
  await sql`CREATE DATABASE ${sql.id(name)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`.execute(root);
  await root.destroy();
  const k = openMigrationDb(access, name);
  open.push(k);
  return k;
}

const enqueueSample = (k: Kysely<unknown>, eventId: string) =>
  enqueue(k, 'payments', 'payments.events', {
    event_id: eventId,
    event_type: 'payments.payee.updated.v1',
    version: 1,
    occurred_at: new Date().toISOString(),
    tenant_id: TENANT_ID,
    actor: { type: 'system', id: 'outbox-baseline-test' },
    correlation_id: randomUUID(),
    data: {},
  });

const rowsOf = async (k: Kysely<unknown>) =>
  (await sql<{ id: string; event_id: string }>`SELECT id, event_id FROM payments_outbox`.execute(k)).rows;

describe('payments_outbox num negócio novo', () => {
  it('grava eventos com ids próprios no schema criado pela baseline versionada', async () => {
    const baselines = JSON.parse(readFileSync(BASELINES_FILE, 'utf8')) as Baseline[];
    const payments = baselines.find((b) => b.domain === 'payments');
    const schema = 't_0190f0a12b3c7d4e8f506a7b8c9d0e01';
    const k = await createSchema(schema);
    expect(await applyBaseline(access, schema, payments as Baseline)).toBe(true);

    const events = [randomUUID(), randomUUID()];
    for (const e of events) await enqueueSample(k, e);

    const rows = await rowsOf(k);
    expect(rows.map((r) => r.event_id).sort()).toEqual([...events].sort());
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
    for (const r of rows) expect(r.id).toHaveLength(26);
  });

  it('conserta o negócio que já existe sem o padrão, e o rollback mantém a gravação', async () => {
    const tenant = (await loadDomainMigrations(SERVICES_DIR, 'payments')).filter((m) => m.space === 'tenant');
    const schema = 't_0190f0a12b3c7d4e8f506a7b8c9d0e02';
    const k = await createSchema(schema);
    await applyPending(access, schema, tenant.filter((m) => m.version < 24));
    // Mesmo estado de um negócio provisionado pela baseline anterior.
    await sql`ALTER TABLE payments_outbox ALTER COLUMN id DROP DEFAULT`.execute(k);
    await expect(enqueueSample(k, randomUUID())).rejects.toMatchObject({ code: 'ER_NO_DEFAULT_FOR_FIELD' });

    const upTo24 = tenant.filter((m) => m.version <= 24);
    expect((await applyPending(access, schema, upTo24)).map((m) => m.version)).toEqual([24]);
    await enqueueSample(k, randomUUID());

    expect((await rollbackLast(access, schema, 'payments', upTo24))?.version).toBe(24);
    await enqueueSample(k, randomUUID());
    expect(await rowsOf(k)).toHaveLength(2);
  });
});

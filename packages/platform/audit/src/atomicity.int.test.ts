import { performance } from 'node:perf_hooks';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOutboxTables, newId } from '@koovela/platform-outbox';
import { db as open } from '@koovela/migrations';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { readAuditOutbox } from './coverage.ts';
import { record, type AuditEntry } from './record.ts';

// T014 — o registro é atômico com a ação: falha na gravação desfaz a ação (REQ-AUD-003).
// T016 — a gravação acrescenta ≤ 50 ms p95 à ação (REQ-AUD-028).
let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;
beforeAll(async () => {
  mysql = await startMysql();
  const root = open({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' });
  await sql`CREATE DATABASE demo`.execute(root);
  await root.destroy();
  db = open({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' }, 'demo', 4) as never;
  await createOutboxTables(db, 'demo');
  await sql`CREATE TABLE demo_thing (id CHAR(36) PRIMARY KEY, created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3))`.execute(db);
}, 180_000);
afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

const entry = (o: Partial<AuditEntry> = {}): AuditEntry => ({
  category: 'management',
  action: 'ops.tenancy.action',
  result: 'allowed',
  actor: { id: newId(), profile: 'sre' },
  requestId: newId(),
  correlationId: newId(),
  ...o,
});

async function action(withRecord: (trx: Kysely<unknown>) => Promise<unknown>): Promise<string> {
  const id = newId();
  await db.transaction().execute(async (trx) => {
    await trx.insertInto('demo_thing').values({ id }).execute();
    await withRecord(trx as unknown as Kysely<unknown>);
  });
  return id;
}
const exists = async (id: string) => Boolean(await db.selectFrom('demo_thing').select('id').where('id', '=', id).executeTakeFirst());

describe('atomicidade', () => {
  it('registro e ação entram juntos', async () => {
    const id = await action((trx) => record(trx as never, 'demo', entry()));
    expect(await exists(id)).toBe(true);
    expect((await readAuditOutbox(db, 'demo')).length).toBeGreaterThan(0);
  });

  it('registro inválido desfaz a ação', async () => {
    const before = (await readAuditOutbox(db, 'demo')).length;
    let id = '';
    await expect(
      db.transaction().execute(async (trx) => {
        id = newId();
        await trx.insertInto('demo_thing').values({ id }).execute();
        await record(trx as never, 'demo', entry({ details: { email: 'x@y.com' } }));
      }),
    ).rejects.toThrow();
    expect(await exists(id)).toBe(false);
    expect((await readAuditOutbox(db, 'demo')).length).toBe(before);
  });

  it('falha do banco na gravação do registro desfaz a ação', async () => {
    await sql`RENAME TABLE demo_outbox TO demo_outbox_off`.execute(db);
    let id = '';
    try {
      await expect(
        db.transaction().execute(async (trx) => {
          id = newId();
          await trx.insertInto('demo_thing').values({ id }).execute();
          await record(trx as never, 'demo', entry());
        }),
      ).rejects.toThrow();
    } finally {
      await sql`RENAME TABLE demo_outbox_off TO demo_outbox`.execute(db);
    }
    expect(await exists(id)).toBe(false);
  });

  it('T016: a gravação acrescenta no máximo 50 ms p95', async () => {
    const samples: number[] = [];
    for (let i = 0; i < 200; i++) {
      await db.transaction().execute(async (trx) => {
        const t0 = performance.now();
        await record(trx as never, 'demo', entry({ idempotencyKey: newId() }));
        samples.push(performance.now() - t0);
      });
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.floor(samples.length * 0.95)] as number;
    expect(p95).toBeLessThanOrEqual(50);
  });
});

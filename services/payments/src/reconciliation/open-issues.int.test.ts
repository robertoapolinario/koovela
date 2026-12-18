import { db as openMigrationDb } from '@koovela/migrations';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as up0001 } from '../../migrations/0001_tenant.ts';
import { up as up0016 } from '../../migrations/0016_reconciliation_issue_details.ts';
import { countOpenIssues } from './job.ts';

/**
 * T061 da 012: divergências abertas e atrasadas (mais de 2 dias úteis, SC-005) que alimentam o painel e o alerta
 * `PaymentsReconciliationIssueStale`.
 */
let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;

// Segunda-feira: o prazo de 2 dias úteis começa na quinta-feira anterior, no mesmo horário.
const NOW = new Date('2026-12-21T12:00:00.000Z');

async function issue(id: string, state: 'open' | 'closed', createdAt: string): Promise<void> {
  await sql`
    INSERT INTO payments_reconciliation_issue (id, run_id, kind, state, issue_key, created_at)
    VALUES (${id}, 'run-1', 'fee_mismatch', ${state}, ${id}, ${new Date(createdAt)})
  `.execute(db);
}

beforeAll(async () => {
  mysql = await startMysql();
  const conn = {
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  };
  const root = openMigrationDb(conn);
  await sql`CREATE DATABASE IF NOT EXISTS t061_tenant`.execute(root);
  await root.destroy();
  db = openMigrationDb({ ...conn, database: 't061_tenant' } as never) as never;
  await sql`USE t061_tenant`.execute(db);
  await up0001(db);
  await up0016(db);
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

describe('countOpenIssues', () => {
  it('sem divergências, zero abertas e zero atrasadas', async () => {
    expect(await countOpenIssues(db, NOW)).toEqual({ open: 0, stale: 0 });
  });

  it('conta só as abertas e marca como atrasadas as criadas antes do prazo de 2 dias úteis', async () => {
    await issue('i-stale-wed', 'open', '2026-12-16T15:00:00.000Z'); // quarta: atrasada
    await issue('i-stale-thu', 'open', '2026-12-17T11:59:00.000Z'); // quinta, antes do horário: atrasada
    await issue('i-fri', 'open', '2026-12-18T09:00:00.000Z'); // sexta: dentro do prazo
    await issue('i-sun', 'open', '2026-12-20T09:00:00.000Z'); // domingo: dentro do prazo
    await issue('i-closed', 'closed', '2026-12-10T09:00:00.000Z'); // fechada: não conta
    expect(await countOpenIssues(db, NOW)).toEqual({ open: 4, stale: 2 });
  });
});

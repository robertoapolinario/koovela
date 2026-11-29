import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyPending, db as migratorDb, ensureSchema, loadAllMigrations, loadDomainMigrations, tenantMigrationsOf, type DbAccess, type LoadedMigration } from '@koovela/migrations';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { FIXTURES_DIR } from '../../__tests__/registry-env.ts';

/**
 * T041 — compatibilidade N/N-1 (REQ-TEN-036). Durante um release convivem as duas versões:
 *   - o código N-1 roda contra schemas já em N (do canário até a troca de versão dos processos);
 *   - o código N roda contra schemas ainda em N-1 (tenant `migration_pending` com atraso ≤ 1).
 * Para cada domínio com migrações de schema de tenant (services/ e o domínio de teste `catalog`),
 * monta um schema em N-1 e outro em N e confere:
 *   1. N não remove tabela nem coluna de N-1, salvo numa `contract` (que só roda com 100% em N);
 *   2. toda escrita mínima que o código N-1 faz em N-1 (as colunas obrigatórias de N-1) funciona em N:
 *      coluna nova é nula ou tem default;
 *   3. a sonda do domínio (`migrations/compat.ts`, o que o código N faz no banco), quando existe,
 *      funciona contra N-1.
 */
const SERVICES = fileURLToPath(new URL('../../../../', import.meta.url));
let mysql: StartedMySqlContainer;
let access: DbAccess;
let root: Kysely<unknown>;
let byDomain: Map<string, { dir: string; migrations: LoadedMigration[] }>;

beforeAll(async () => {
  mysql = await startMysql();
  access = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  root = migratorDb(access);
  byDomain = new Map();
  for (const m of tenantMigrationsOf(await loadAllMigrations(SERVICES))) {
    const e = byDomain.get(m.domain) ?? { dir: join(SERVICES, m.domain, 'migrations'), migrations: [] };
    e.migrations.push(m);
    byDomain.set(m.domain, e);
  }
  byDomain.set('catalog', { dir: join(FIXTURES_DIR, 'catalog', 'migrations'), migrations: tenantMigrationsOf(await loadDomainMigrations(FIXTURES_DIR, 'catalog')) });
});
afterAll(async () => {
  await root?.destroy();
  await mysql?.stop();
});

interface Column {
  table: string;
  column: string;
  nullable: boolean;
  hasDefault: boolean;
  generated: boolean;
  type: string;
  octets: number | null;
}

async function columns(schema: string): Promise<Column[]> {
  const r = await sql<{ t: string; c: string; n: string; d: string | null; x: string; ty: string; o: number | null }>`
    SELECT TABLE_NAME AS t, COLUMN_NAME AS c, IS_NULLABLE AS n, COLUMN_DEFAULT AS d, EXTRA AS x, DATA_TYPE AS ty, CHARACTER_OCTET_LENGTH AS o
    FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ${schema} AND TABLE_NAME <> '_migrations' ORDER BY TABLE_NAME, ORDINAL_POSITION`.execute(root);
  return r.rows.map((x) => ({ table: x.t, column: x.c, nullable: x.n === 'YES', hasDefault: x.d !== null || /auto_increment|DEFAULT_GENERATED/i.test(x.x), generated: /GENERATED/i.test(x.x) && !/DEFAULT_GENERATED/i.test(x.x), type: x.ty, octets: x.o === null ? null : Number(x.o) }));
}

/** Valor sintético por tipo, para a escrita mínima do código N-1. */
function value(c: Column, i: number) {
  if (/int|decimal|float|double/.test(c.type)) return sql.lit(1);
  if (/binary|blob/.test(c.type)) return sql`${Buffer.alloc(Math.min(c.octets ?? 16, 16), i + 1)}`;
  if (/datetime|timestamp/.test(c.type)) return sql`UTC_TIMESTAMP(6)`;
  if (c.type === 'date') return sql`UTC_DATE()`;
  if (c.type === 'json') return sql`'{}'`;
  return sql`${'x'.repeat(Math.min(c.octets ?? 1, 1))}`;
}

async function minimalWrite(schema: string, table: string, required: readonly Column[], i: number): Promise<void> {
  await root.connection().execute(async (c) => {
    await sql`SET SESSION FOREIGN_KEY_CHECKS = 0`.execute(c);
    try {
      const cols = sql.join(required.map((x) => sql.id(x.column)));
      const vals = sql.join(required.map((x) => value(x, i)));
      await sql`INSERT INTO ${sql.id(schema, table)} (${cols}) VALUES (${vals})`.execute(c);
    } finally {
      await sql`SET SESSION FOREIGN_KEY_CHECKS = 1`.execute(c);
    }
  });
}

describe('compatibilidade N/N-1 por domínio', () => {
  it('há pelo menos um domínio com duas versões para conferir', () => {
    expect([...byDomain.values()].filter((d) => d.migrations.length >= 2).length).toBeGreaterThanOrEqual(1);
  });

  it('em cada domínio, N-1 e N convivem', async () => {
    const checked: string[] = [];
    for (const [domain, { dir, migrations }] of byDomain) {
      if (migrations.length < 2) continue;
      const last = migrations.at(-1) as LoadedMigration;
      const prev = `compat_prev_${domain}`;
      const curr = `compat_curr_${domain}`;
      for (const s of [prev, curr]) await ensureSchema(root, s);
      await applyPending(access, prev, migrations.slice(0, -1));
      await applyPending(access, curr, migrations);
      const before = await columns(prev);
      const after = await columns(curr);

      // 1. nada some fora de contract.
      if (last.phase !== 'contract') {
        const missing = before.filter((b) => !after.some((a) => a.table === b.table && a.column === b.column)).map((b) => `${b.table}.${b.column}`);
        expect(missing, `${domain}/${last.name} remove coluna fora de contract`).toEqual([]);
      }

      // 2. a escrita mínima de N-1 funciona em N.
      const tables = [...new Set(before.map((c) => c.table))];
      for (const [i, t] of tables.entries()) {
        const required = before.filter((c) => c.table === t && !c.nullable && !c.hasDefault && !c.generated);
        let worksOnPrev = true;
        try {
          await minimalWrite(prev, t, required, i);
        } catch {
          worksOnPrev = false; // CHECK do domínio que o valor sintético não satisfaz: fora da sonda genérica
        }
        if (worksOnPrev) await expect(minimalWrite(curr, t, required, i), `${domain}: escrita de N-1 em ${t} falha em N`).resolves.toBeUndefined();
      }

      // 3. a sonda do código N contra N-1.
      const compat = join(dir, 'compat.ts');
      if (existsSync(compat)) {
        const { probe } = (await import(pathToFileURL(compat).href)) as { probe: (db: Kysely<unknown>) => Promise<void> };
        const k = migratorDb(access, prev);
        try {
          await expect(probe(k), `${domain}: o código N falha contra N-1`).resolves.toBeUndefined();
        } finally {
          await k.destroy();
        }
      }
      checked.push(domain);
    }
    expect(checked).toContain('catalog');
  });

  it('a sonda detecta código N que exige coluna nova', async () => {
    // Controle: um código que grava `note` (v2) direto quebra em N-1, e a sonda acusaria.
    const k = migratorDb(access, 'compat_prev_catalog');
    try {
      await expect(sql`INSERT INTO catalog_service (id, category_id, price_cents, note) VALUES (${Buffer.alloc(16, 9)}, ${Buffer.alloc(16, 1)}, 1, 'n')`.execute(k)).rejects.toMatchObject({ code: 'ER_BAD_FIELD_ERROR' });
    } finally {
      await k.destroy();
    }
  });
});

import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { sql, type Kysely } from 'kysely';
import { applyPending, ensureHistory } from './apply.ts';
import { loadAllMigrations, MigrationError, type LoadedMigration, type Phase } from './migration.ts';
import { db, type DbAccess } from './runner.ts';

/**
 * Baseline por domínio (spec 002, T030; research R5). É o DDL consolidado da versão atual, gerado a
 * partir de um schema migrado do zero e verificado por checksum. O provisionamento aplica a baseline
 * em vez de reexecutar o histórico, para o p95 ficar abaixo de 2 minutos (REQ-TEN-020). Também é a
 * forma de levar as migrações de tenant para a imagem do `workers`, que só contém o bundle.
 *
 * O arquivo versionado `baselines/baselines.json` é gerado por `pnpm --filter @koovela/migrations
 * baseline` (passo do release, `.github/workflows/deliver.yml`). O teste de equivalência
 * (`baseline-equivalence.int.test.ts`) falha no PR quando ele fica desatualizado.
 */
export interface BaselineMigration {
  readonly version: number;
  readonly name: string;
  readonly phase: Phase;
  readonly checksum: string;
}

export interface Baseline {
  readonly domain: string;
  /** Última versão coberta (data-model.md `tenant_domain_version.version`). */
  readonly version: number;
  /** Fase da última migração coberta (data-model.md `tenant_domain_version.phase`). */
  readonly phase: Phase;
  readonly migrations: readonly BaselineMigration[];
  /** Tabelas só com `INSERT`/`SELECT` para o role do domínio (research R3). */
  readonly appendOnly: readonly string[];
  readonly tables: readonly string[];
  /** `CREATE TABLE` de cada tabela, em ordem alfabética, sem nome de schema. */
  readonly statements: readonly string[];
  /** SHA-256 de tudo acima. */
  readonly checksum: string;
}

export const BASELINES_FILE = fileURLToPath(new URL('../baselines/baselines.json', import.meta.url));

export const tenantMigrationsOf = (ms: readonly LoadedMigration[]): LoadedMigration[] => ms.filter((m) => m.space === 'tenant');

const normalize = (ddl: string): string => ddl.replace(/ AUTO_INCREMENT=\d+/, '');

/** Estrutura de um schema: `SHOW CREATE TABLE` de cada tabela, menos o histórico `_migrations`. */
export async function structureOf(k: Kysely<unknown>, schema: string): Promise<Record<string, string>> {
  const tables = await sql<{ name: string }>`
    SELECT TABLE_NAME AS name FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = ${schema} AND TABLE_TYPE = 'BASE TABLE' AND TABLE_NAME <> '_migrations' ORDER BY TABLE_NAME`.execute(k);
  const out: Record<string, string> = {};
  for (const { name } of tables.rows) {
    const r = await sql<{ 'Create Table': string }>`SHOW CREATE TABLE ${sql.id(schema, name)}`.execute(k);
    out[name] = normalize(r.rows[0]?.['Create Table'] ?? '');
  }
  return out;
}

async function assertOnlyTables(k: Kysely<unknown>, schema: string): Promise<void> {
  const r = await sql<{ n: number }>`
    SELECT (SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ${schema})
         + (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ${schema})
         + (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ${schema}) AS n`.execute(k);
  if (Number(r.rows[0]?.n) > 0) throw new MigrationError('migration_rejected', `${schema}: view, trigger ou rotina não entram na baseline`);
}

function checksumOf(b: Omit<Baseline, 'checksum'>): string {
  return createHash('sha256')
    .update(JSON.stringify([b.domain, b.version, b.phase, b.migrations, b.appendOnly, b.tables, b.statements]))
    .digest('hex');
}

/**
 * Gera a baseline de um domínio aplicando todas as migrações de tenant num schema vazio. O schema de
 * trabalho fica no MySQL descartável do passo de release (nada aqui apaga schema; REQ-TEN-013).
 */
export async function generateBaseline(access: DbAccess, scratchSchema: string, migrations: readonly LoadedMigration[]): Promise<Baseline> {
  const ms = [...migrations].sort((a, b) => a.version - b.version);
  const domain = ms[0]?.domain;
  if (!domain || ms.some((m) => m.domain !== domain || m.space !== 'tenant')) throw new Error('baseline: migrações de tenant de um só domínio');
  const root = db(access);
  try {
    await sql`CREATE DATABASE IF NOT EXISTS ${sql.id(scratchSchema)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`.execute(root);
    if (Object.keys(await structureOf(root, scratchSchema)).length > 0) throw new Error(`baseline: ${scratchSchema} não está vazio`);
    await applyPending(access, scratchSchema, ms);
    await assertOnlyTables(root, scratchSchema);
    const structure = await structureOf(root, scratchSchema);
    const last = ms.at(-1) as LoadedMigration;
    const body = {
      domain,
      version: last.version,
      phase: last.phase,
      migrations: ms.map((m) => ({ version: m.version, name: m.name, phase: m.phase, checksum: m.checksum })),
      appendOnly: [...new Set(ms.flatMap((m) => m.appendOnly))].sort(),
      tables: Object.keys(structure),
      statements: Object.values(structure),
    };
    return { ...body, checksum: checksumOf(body) };
  } finally {
    await root.destroy();
  }
}

/** Baselines de todos os domínios com migrações de tenant em `services/`, em ordem de domínio. */
export async function generateBaselines(access: DbAccess, servicesDir: string, scratchPrefix = 'koovela_baseline'): Promise<Baseline[]> {
  const all = tenantMigrationsOf(await loadAllMigrations(servicesDir));
  const domains = [...new Set(all.map((m) => m.domain))].sort();
  const out: Baseline[] = [];
  for (const d of domains) out.push(await generateBaseline(access, `${scratchPrefix}_${d}`, all.filter((m) => m.domain === d)));
  return out;
}

/** A baseline cobre exatamente estas migrações (mesmas versões e checksums)? */
export const baselineMatches = (b: Baseline, migrations: readonly LoadedMigration[]): boolean => {
  const ms = migrations.filter((m) => m.domain === b.domain).sort((x, y) => x.version - y.version);
  return ms.length === b.migrations.length && ms.every((m, i) => m.version === b.migrations[i]?.version && m.checksum === b.migrations[i]?.checksum);
};

/**
 * Aplica a baseline num schema de tenant. Devolve `false` se o domínio já tem histórico ali (passo
 * idempotente: repetir continua de onde parou; REQ-TEN-024). As tabelas são criadas com `IF NOT
 * EXISTS` e o histórico entra num único `INSERT`, depois delas.
 */
export async function applyBaseline(access: DbAccess, schema: string, b: Baseline): Promise<boolean> {
  const { checksum, ...body } = b;
  if (checksumOf(body) !== checksum) throw new MigrationError('migration_checksum_mismatch', `baseline_checksum_mismatch: ${b.domain}`);
  const k = db(access, schema);
  try {
    await ensureHistory(k);
    const has = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM _migrations WHERE domain = ${b.domain}`.execute(k);
    if (Number(has.rows[0]?.n) > 0) return false;
    await k.connection().execute(async (c) => {
      await sql`SET SESSION FOREIGN_KEY_CHECKS = 0`.execute(c);
      try {
        for (const s of b.statements) await sql.raw(s.replace(/^CREATE TABLE /, 'CREATE TABLE IF NOT EXISTS ')).execute(c);
      } finally {
        await sql`SET SESSION FOREIGN_KEY_CHECKS = 1`.execute(c);
      }
    });
    if (b.migrations.length > 0) {
      const rows = sql.join(b.migrations.map((m) => sql`(${b.domain}, ${m.version}, ${m.phase}, ${m.checksum})`));
      await sql`INSERT IGNORE INTO _migrations (domain, version, phase, checksum) VALUES ${rows}`.execute(k);
    }
    return true;
  } finally {
    await k.destroy();
  }
}

/**
 * Verificação de estrutura do provisionamento (T031, passo 5): as tabelas do schema e a última versão
 * de cada domínio em `_migrations` são exatamente as das baselines. Erro com `code` estável.
 */
export async function verifyBaselineStructure(admin: Kysely<unknown>, schema: string, baselines: readonly Baseline[]): Promise<void> {
  const actual = Object.keys(await structureOf(admin, schema));
  const expected = baselines.flatMap((b) => b.tables).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw Object.assign(new Error(`${schema}: tabelas diferentes da baseline`), { code: 'structure_mismatch' });
  if (baselines.length === 0) return;
  const hist = await sql<{ domain: string; version: number }>`SELECT domain, MAX(version) AS version FROM ${sql.id(schema, '_migrations')} GROUP BY domain`.execute(admin);
  for (const b of baselines) {
    if (Number(hist.rows.find((h) => h.domain === b.domain)?.version) !== b.version) {
      throw Object.assign(new Error(`${schema}: ${b.domain} fora da versão da baseline`), { code: 'version_mismatch' });
    }
  }
}

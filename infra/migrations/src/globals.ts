import { sql, type Kysely } from 'kysely';
import type { GlobalSpace } from '@koovela/platform-tenancy';
import { applyPending, ensureHistory, ensureSchema, onSchema, type AppliedMigration, type SchemaTarget } from './apply.ts';
import { applyTableGrants, ensureRole, isSharedSchema, roleFor } from './grants.ts';
import { MigrationError, type LoadedMigration } from './migration.ts';
import { db, schemaFor, type DbAccess } from './runner.ts';

/**
 * Alvo "globais" do executor único (spec 002, T065; research R1; REQ-TEN-005/030). Cria e migra os
 * três espaços globais, sempre antes de qualquer tenant (research R4):
 *   - `koovela_platform`: compartilhado por prefixo de tabela (`tenancy_*`, `platform_*`, …), grant
 *     por tabela ao role do dono;
 *   - `koovela_identity`: dono único `identity` (conteúdo na 003), DML no schema inteiro para `r_identity`;
 *   - `koovela_projections`: compartilhado por prefixo, como o `koovela_platform`.
 * Registra cada espaço em `koovela_platform.tenancy_global_space` (data-model.md `global_space.name`,
 * `global_space.owner_domain`, `global_space.version`), com a versão = quantidade de migrações
 * aplicadas no espaço (cresce a cada migração e volta no rollback).
 *
 * Adoção do histórico da 001: um domínio cujo schema da 001 é o próprio espaço (`platform` →
 * `koovela_platform`) pode ter migrações aplicadas pelo executor antigo (`kysely_migration`). Elas
 * entram em `_migrations` sem rodar de novo; daí em diante só este executor migra o espaço.
 */
export const GLOBAL_OWNER: Readonly<Record<GlobalSpace, string>> = {
  koovela_platform: 'shared',
  koovela_identity: 'identity',
  koovela_projections: 'shared',
};

/** `koovela_platform` primeiro: o registro dos espaços (e dos tenants) mora nele. */
export const GLOBAL_ORDER: readonly GlobalSpace[] = ['koovela_platform', 'koovela_identity', 'koovela_projections'];

export interface GlobalSpaceResult {
  readonly name: GlobalSpace;
  readonly owner_domain: string;
  readonly version: number;
  readonly applied: readonly AppliedMigration[];
  readonly adopted: readonly string[];
}

export interface GlobalsOptions {
  /** Domínios do repositório, donos possíveis de tabelas por prefixo. */
  readonly domains: readonly string[];
  /** Pool do executor já aberto (orquestrador); sem ele, abre um por chamada. */
  readonly target?: SchemaTarget;
}

export const globalMigrationsOf = (ms: readonly LoadedMigration[]): LoadedMigration[] => ms.filter((m) => m.space !== 'tenant');

/** Forma das migrações globais: `koovela_identity` só do `identity` (dono único). */
export function assertGlobalOwners(migrations: readonly LoadedMigration[]): void {
  for (const m of globalMigrationsOf(migrations)) {
    const owner = GLOBAL_OWNER[m.space as GlobalSpace];
    if (owner !== 'shared' && m.domain !== owner) {
      throw new MigrationError('migration_invalid_space', `${m.domain}/${m.name}: ${m.space} é do domínio ${owner}`);
    }
  }
}

async function tableExists(admin: Kysely<unknown>, schema: string, table: string): Promise<boolean> {
  const r = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${schema} AND TABLE_NAME = ${table}`.execute(admin);
  return Number(r.rows[0]?.n) > 0;
}

async function adoptLegacy(target: SchemaTarget, admin: Kysely<unknown>, space: GlobalSpace, migrations: readonly LoadedMigration[]): Promise<string[]> {
  const legacy = migrations.filter((m) => schemaFor(m.domain) === space);
  if (legacy.length === 0 || !(await tableExists(admin, space, 'kysely_migration'))) return [];
  return onSchema(target, space, async (k) => {
    await ensureHistory(k);
    const done = new Set((await sql<{ name: string }>`SELECT name FROM kysely_migration`.execute(k)).rows.map((r) => r.name));
    const have = (await sql<{ domain: string; version: number }>`SELECT domain, version FROM _migrations`.execute(k)).rows;
    const out: string[] = [];
    for (const m of legacy) {
      if (!done.has(m.name) || have.some((h) => h.domain === m.domain && Number(h.version) === m.version)) continue;
      await sql`INSERT INTO _migrations (domain, version, phase, checksum) VALUES (${m.domain}, ${m.version}, ${m.phase}, ${m.checksum})`.execute(k);
      out.push(`${m.domain}/${m.name}`);
    }
    return out;
  });
}

async function grantSpace(admin: Kysely<unknown>, space: GlobalSpace, options: GlobalsOptions, migrations: readonly LoadedMigration[]): Promise<void> {
  if (isSharedSchema(space)) {
    await applyTableGrants(admin, space, { domains: options.domains, appendOnly: new Set(migrations.flatMap((m) => m.appendOnly)) });
    return;
  }
  const owner = GLOBAL_OWNER[space];
  await ensureRole(admin, owner);
  await sql.raw(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${space}\`.* TO '${roleFor(owner)}'`).execute(admin);
}

async function register(admin: Kysely<unknown>, space: GlobalSpace, version: number): Promise<void> {
  // O registro é do `tenancy` (0001_platform_registry); antes dele existir não há onde gravar.
  if (!(await tableExists(admin, 'koovela_platform', 'tenancy_global_space'))) return;
  await sql`INSERT INTO koovela_platform.tenancy_global_space (name, owner_domain, version) VALUES (${space}, ${GLOBAL_OWNER[space]}, ${version})
            ON DUPLICATE KEY UPDATE owner_domain = VALUES(owner_domain), version = VALUES(version)`.execute(admin);
}

export const GLOBALS_LOCK = 'koovela:migration:globals';

/**
 * Cria e migra os três espaços globais. Idempotente: repetir não aplica nada nem muda a versão.
 * Duas chamadas ao mesmo tempo (dois `migrate` no mesmo banco) se enfileiram pela trava
 * `koovela:migration:globals`, numa conexão sem schema (o `koovela_platform` pode não existir ainda).
 */
export async function migrateGlobals(access: DbAccess, migrations: readonly LoadedMigration[], options: GlobalsOptions): Promise<GlobalSpaceResult[]> {
  const globals = globalMigrationsOf(migrations);
  assertGlobalOwners(globals);
  const lockConn = db(access);
  try {
    return await lockConn.connection().execute(async (c) => {
      const got = await sql<{ got: number | null }>`SELECT GET_LOCK(${GLOBALS_LOCK}, 300) AS got`.execute(c);
      if (Number(got.rows[0]?.got) !== 1) throw new MigrationError('migration_rejected', 'outra migração dos espaços globais não terminou em 5 min');
      try {
        return await migrateGlobalsLocked(access, globals, options);
      } finally {
        await sql`SELECT RELEASE_LOCK(${GLOBALS_LOCK})`.execute(c);
      }
    });
  } finally {
    await lockConn.destroy();
  }
}

async function migrateGlobalsLocked(access: DbAccess, globals: readonly LoadedMigration[], options: GlobalsOptions): Promise<GlobalSpaceResult[]> {
  const target = options.target ?? access;
  const admin = 'pool' in target ? target.pool : db(access);
  try {
    const out: GlobalSpaceResult[] = [];
    for (const space of GLOBAL_ORDER) {
      const ms = globals.filter((m) => m.space === space);
      await ensureSchema(admin, space);
      const adopted = await adoptLegacy(target, admin, space, ms);
      const applied = await applyPending(target, space, ms);
      await grantSpace(admin, space, options, ms);
      const version = await onSchema(target, space, async (k) => {
        await ensureHistory(k);
        return Number((await sql<{ n: number }>`SELECT COUNT(*) AS n FROM _migrations`.execute(k)).rows[0]?.n);
      });
      out.push({ name: space, owner_domain: GLOBAL_OWNER[space], version, applied, adopted });
    }
    // Depois de migrar o koovela_platform, o registro existe: grava os três.
    for (const r of out) await register(admin, r.name, r.version);
    return out;
  } finally {
    if (!('pool' in target)) await admin.destroy();
  }
}


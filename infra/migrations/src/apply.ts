import { sql, type Kysely } from 'kysely';
import { checkMigration } from './check.ts';
import { MigrationError, verifyChecksums, type AppliedRow, type LoadedMigration } from './migration.ts';
import { db, type DbAccess } from './runner.ts';

/**
 * Aplicação das migrações num schema (spec 002, T017): valida forma, prefixo e DDL, confere o
 * checksum do que já foi aplicado e registra cada migração em `_migrations` (data-model §2). Roda
 * com a credencial do executor (`koovela_migrator`). DDL do MySQL não é transacional, então cada
 * migração é registrada logo depois de aplicada; repetir continua de onde parou.
 */
export interface AppliedMigration {
  readonly domain: string;
  readonly version: number;
  readonly name: string;
  readonly phase: string;
}

export async function ensureSchema(admin: Kysely<unknown>, schema: string): Promise<void> {
  await sql`CREATE DATABASE IF NOT EXISTS ${sql.id(schema)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`.execute(admin);
}

export async function ensureHistory(k: Kysely<unknown>): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS _migrations (
    domain VARCHAR(32) NOT NULL,
    version INT NOT NULL,
    phase VARCHAR(8) NOT NULL,
    checksum CHAR(64) NOT NULL,
    applied_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (domain, version),
    CONSTRAINT _migrations_phase_ck CHECK (phase IN ('expand', 'migrate', 'contract'))
  )`.execute(k);
}

async function applied(k: Kysely<unknown>): Promise<(AppliedRow & { phase: string })[]> {
  const r = await sql<AppliedRow & { phase: string }>`SELECT domain, version, checksum, phase FROM _migrations ORDER BY version, domain`.execute(k);
  return r.rows.map((x) => ({ ...x, version: Number(x.version) }));
}

/** Recusa a migração que viola prefixo, schema escrito ou DDL online, antes de tocar no banco. */
export async function assertValid(migrations: readonly LoadedMigration[]): Promise<void> {
  for (const m of migrations) {
    const v = await checkMigration(m);
    if (v.length > 0) {
      const detail = v.map((x) => `${x.code}${x.table ? ` (${x.table})` : ''} em ${x.direction}`).join('; ');
      throw new MigrationError('migration_rejected', `${m.domain}/${m.name}: ${detail}`);
    }
  }
}

/** Aplica, em ordem, as migrações pendentes no schema. Devolve as aplicadas agora. */
export async function applyPending(access: DbAccess, schema: string, migrations: readonly LoadedMigration[]): Promise<AppliedMigration[]> {
  await assertValid(migrations);
  const k = db(access, schema);
  try {
    await ensureHistory(k);
    const done = await applied(k);
    verifyChecksums(done, migrations);
    const pending = migrations
      .filter((m) => !done.some((d) => d.domain === m.domain && d.version === m.version))
      .sort((a, b) => a.version - b.version || a.domain.localeCompare(b.domain));
    const out: AppliedMigration[] = [];
    for (const m of pending) {
      await m.up(k);
      await sql`INSERT INTO _migrations (domain, version, phase, checksum) VALUES (${m.domain}, ${m.version}, ${m.phase}, ${m.checksum})`.execute(k);
      out.push({ domain: m.domain, version: m.version, name: m.name, phase: m.phase });
    }
    return out;
  } finally {
    await k.destroy();
  }
}

/**
 * Reverte a última migração aplicada de um domínio no schema. Uma `contract` aplicada não volta:
 * é preciso uma migração corretiva (edge case da spec; REQ-TEN-036).
 */
export async function rollbackLast(access: DbAccess, schema: string, domain: string, migrations: readonly LoadedMigration[]): Promise<AppliedMigration | undefined> {
  const k = db(access, schema);
  try {
    await ensureHistory(k);
    const done = (await applied(k)).filter((d) => d.domain === domain);
    verifyChecksums(done, migrations);
    const last = done.at(-1);
    if (!last) return undefined;
    const m = migrations.find((x) => x.domain === domain && x.version === last.version) as LoadedMigration;
    if (m.phase === 'contract') {
      throw new MigrationError('migration_contract_rollback_forbidden', `${domain}/${m.name} é contract; crie uma migração corretiva`);
    }
    await m.down(k);
    await sql`DELETE FROM _migrations WHERE domain = ${domain} AND version = ${m.version}`.execute(k);
    return { domain, version: m.version, name: m.name, phase: m.phase };
  } finally {
    await k.destroy();
  }
}

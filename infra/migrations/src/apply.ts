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
/**
 * Onde rodar: com a credencial (abre e fecha um pool só para o schema) ou num pool já aberto do
 * executor (`{ pool }`), numa conexão dedicada com `USE <schema>`. O orquestrador da 002 usa um pool
 * por execução: abrir pools por tenant esgota as conexões com centenas de schemas.
 */
export type SchemaTarget = DbAccess | { readonly pool: Kysely<unknown> };

export async function onSchema<T>(target: SchemaTarget, schema: string, fn: (k: Kysely<unknown>) => Promise<T>): Promise<T> {
  if ('pool' in target) {
    return target.pool.connection().execute(async (c) => {
      await sql`USE ${sql.id(schema)}`.execute(c);
      return fn(c);
    });
  }
  const k = db(target, schema);
  try {
    return await fn(k);
  } finally {
    await k.destroy();
  }
}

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

export interface ApplyOptions {
  /**
   * Chamado antes de cada migração pendente (spec 002, T042): o orquestrador sabe em que migração
   * uma falha aconteceu (posição, sem dado de linha) e os testes injetam falha.
   */
  readonly onStart?: (m: LoadedMigration) => void | Promise<void>;
}

/** Aplica, em ordem, as migrações pendentes no schema. Devolve as aplicadas agora. */
export async function applyPending(target: SchemaTarget, schema: string, migrations: readonly LoadedMigration[], options: ApplyOptions = {}): Promise<AppliedMigration[]> {
  await assertValid(migrations);
  return onSchema(target, schema, async (k) => {
    await ensureHistory(k);
    const done = await applied(k);
    verifyChecksums(done, migrations);
    const pending = migrations
      .filter((m) => !done.some((d) => d.domain === m.domain && d.version === m.version))
      .sort((a, b) => a.version - b.version || a.domain.localeCompare(b.domain));
    const out: AppliedMigration[] = [];
    for (const m of pending) {
      await options.onStart?.(m);
      await m.up(k);
      await sql`INSERT INTO _migrations (domain, version, phase, checksum) VALUES (${m.domain}, ${m.version}, ${m.phase}, ${m.checksum})`.execute(k);
      out.push({ domain: m.domain, version: m.version, name: m.name, phase: m.phase });
    }
    return out;
  });
}

/**
 * Reverte a última migração aplicada de um domínio no schema. Uma `contract` aplicada não volta:
 * é preciso uma migração corretiva (edge case da spec; REQ-TEN-036).
 */
export async function rollbackLast(target: SchemaTarget, schema: string, domain: string, migrations: readonly LoadedMigration[]): Promise<AppliedMigration | undefined> {
  return onSchema(target, schema, async (k) => {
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
  });
}

/** Linha de `_migrations` lida para reverter (spec 002, T044). */
export interface HistoryRow {
  readonly domain: string;
  readonly version: number;
  readonly phase: string;
  readonly applied_at: Date;
}

/** Histórico do schema, em ordem de aplicação. */
export async function historyOf(target: SchemaTarget, schema: string): Promise<HistoryRow[]> {
  return onSchema(target, schema, async (k) => {
    await ensureHistory(k);
    const r = await sql<HistoryRow>`SELECT domain, version, phase, applied_at FROM _migrations ORDER BY applied_at, version, domain`.execute(k);
    return r.rows.map((x) => ({ ...x, version: Number(x.version) }));
  });
}

/**
 * Reverte, em ordem inversa (versão decrescente), as migrações indicadas, que têm de estar aplicadas
 * no schema. Recusa tudo, antes de tocar no banco, se alguma for `contract` (REQ-TEN-036) ou não
 * tiver o arquivo no repositório. Devolve as revertidas agora; as já revertidas são ignoradas, então
 * repetir continua de onde parou.
 */
export async function revertMigrations(
  target: SchemaTarget,
  schema: string,
  targets: readonly { readonly domain: string; readonly version: number }[],
  migrations: readonly LoadedMigration[],
): Promise<AppliedMigration[]> {
  return onSchema(target, schema, async (k) => {
    await ensureHistory(k);
    const done = await applied(k);
    verifyChecksums(done.filter((d) => targets.some((t) => t.domain === d.domain)), migrations);
    const plan = targets
      .filter((t) => done.some((d) => d.domain === t.domain && d.version === t.version))
      .map((t) => {
        const m = migrations.find((x) => x.domain === t.domain && x.version === t.version);
        if (!m) throw new MigrationError('migration_missing_file', `${t.domain} v${t.version} aplicada e ausente do repositório`);
        if (m.phase === 'contract') throw new MigrationError('migration_contract_rollback_forbidden', `${m.domain}/${m.name} é contract; crie uma migração corretiva`);
        return m;
      })
      .sort((a, b) => b.version - a.version || b.domain.localeCompare(a.domain));
    const out: AppliedMigration[] = [];
    for (const m of plan) {
      await m.down(k);
      await sql`DELETE FROM _migrations WHERE domain = ${m.domain} AND version = ${m.version}`.execute(k);
      out.push({ domain: m.domain, version: m.version, name: m.name, phase: m.phase });
    }
    return out;
  });
}

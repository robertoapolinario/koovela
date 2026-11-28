import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Kysely } from 'kysely';
import { GLOBAL_SPACES, type GlobalSpace } from '@koovela/platform-tenancy';

/**
 * Forma de uma migração do executor único (spec 002, T017; research R4; REQ-TEN-030/031).
 * Arquivo `services/<domínio>/migrations/NNNN_<nome>.ts` com `phase`, `up`, `down` e, se não for no
 * schema do tenant, `space`. O checksum é o SHA-256 do arquivo, gravado em `_migrations` ao aplicar.
 */
export const PHASES = ['expand', 'migrate', 'contract'] as const;
export type Phase = (typeof PHASES)[number];
export type Space = 'tenant' | GlobalSpace;

// Migrações recebem o Kysely já apontado para o schema alvo; o tipo do banco é do domínio.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MigrationDb = Kysely<any>;

export interface LoadedMigration {
  readonly domain: string;
  readonly version: number;
  readonly name: string;
  readonly file: string;
  readonly phase: Phase;
  readonly space: Space;
  readonly checksum: string;
  /** Tabelas só com `INSERT`/`SELECT` para o role do domínio (research R3). */
  readonly appendOnly: readonly string[];
  readonly up: (db: MigrationDb) => Promise<void>;
  readonly down: (db: MigrationDb) => Promise<void>;
}

export type MigrationErrorCode =
  | 'migration_missing_up'
  | 'migration_missing_down'
  | 'migration_invalid_phase'
  | 'migration_invalid_space'
  | 'migration_duplicate_version'
  | 'migration_checksum_mismatch'
  | 'migration_missing_file'
  | 'migration_rejected'
  | 'migration_contract_rollback_forbidden';

export class MigrationError extends Error {
  readonly code: MigrationErrorCode;
  constructor(code: MigrationErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'MigrationError';
    this.code = code;
  }
}

const FILE = /^(\d{4})_([a-z0-9_]+)\.ts$/;
const SPACES: readonly string[] = ['tenant', ...GLOBAL_SPACES];

/** Carrega e valida as migrações de um domínio, em ordem de versão. Sem pasta, nenhuma. */
export async function loadDomainMigrations(servicesDir: string, domain: string): Promise<LoadedMigration[]> {
  const dir = join(servicesDir, domain, 'migrations');
  if (!existsSync(dir)) return [];
  const files = (await readdir(dir)).filter((f) => FILE.test(f) && !f.endsWith('.test.ts')).sort();
  const out: LoadedMigration[] = [];
  for (const f of files) {
    const file = join(dir, f);
    const checksum = createHash('sha256').update(await readFile(file)).digest('hex');
    const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    const m = toLoadedMigration(domain, f, file, checksum, mod);
    if (out.some((x) => x.version === m.version)) throw new MigrationError('migration_duplicate_version', `${domain}/${f}: versão ${m.version} repetida`);
    out.push(m);
  }
  return out;
}

/**
 * Valida o módulo de uma migração e monta o `LoadedMigration`. Usado pelo carregamento do disco e
 * pelo manifesto embutido nos bundles (`manifest.ts`), com as mesmas regras.
 */
export function toLoadedMigration(domain: string, fileName: string, file: string, checksum: string, mod: Record<string, unknown>): LoadedMigration {
  const match = FILE.exec(fileName);
  const where = `${domain}/${fileName}`;
  if (!match) throw new MigrationError('migration_rejected', `${where}: nome fora do padrão NNNN_<nome>.ts`);
  const [, num, rest] = match as RegExpExecArray;
  if (typeof mod.up !== 'function') throw new MigrationError('migration_missing_up', `${where} não exporta up()`);
  if (typeof mod.down !== 'function') throw new MigrationError('migration_missing_down', `${where} não exporta down() (REQ-TEN-031)`);
  if (!(PHASES as readonly unknown[]).includes(mod.phase)) {
    throw new MigrationError('migration_invalid_phase', `${where}: phase deve ser expand, migrate ou contract`);
  }
  const space = (mod.space ?? 'tenant') as Space;
  if (!SPACES.includes(space)) throw new MigrationError('migration_invalid_space', `${where}: space desconhecido ${String(space)}`);
  return {
    domain,
    version: Number(num),
    name: `${num}_${rest}`,
    file,
    phase: mod.phase as Phase,
    space,
    checksum,
    appendOnly: Array.isArray(mod.appendOnly) ? (mod.appendOnly as string[]) : [],
    up: mod.up as LoadedMigration['up'],
    down: mod.down as LoadedMigration['down'],
  };
}

/** Todas as migrações dos domínios em `services/`. */
export async function loadAllMigrations(servicesDir: string): Promise<LoadedMigration[]> {
  const domains = (await readdir(servicesDir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  return (await Promise.all(domains.map((d) => loadDomainMigrations(servicesDir, d)))).flat();
}

export interface AppliedRow {
  readonly domain: string;
  readonly version: number;
  readonly checksum: string;
}

/** Uma migração já aplicada não pode mudar nem sumir (research R4). */
export function verifyChecksums(applied: readonly AppliedRow[], loaded: readonly LoadedMigration[]): void {
  for (const a of applied) {
    const m = loaded.find((x) => x.domain === a.domain && x.version === a.version);
    if (!m) {
      // Outro domínio do mesmo schema compartilhado: fora do que foi carregado agora.
      if (loaded.some((x) => x.domain === a.domain)) {
        throw new MigrationError('migration_missing_file', `${a.domain} v${a.version} aplicada e ausente do repositório`);
      }
      continue;
    }
    if (m.checksum !== a.checksum) {
      throw new MigrationError('migration_checksum_mismatch', `${m.domain}/${m.name} mudou depois de aplicada; crie uma migração nova`);
    }
  }
}

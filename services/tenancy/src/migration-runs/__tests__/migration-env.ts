import { sql } from 'kysely';
import { loadDomainMigrations, tenantMigrationsOf, type LoadedMigration, type MigrationDb, type Phase } from '@koovela/migrations';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, schemaNameFor, uuidToBin } from '@koovela/platform-tenancy';
import { generateTenants } from '@koovela/testing-tenants';
import { FIXTURES_DIR, startRegistry, type RegistryEnv } from '../../__tests__/registry-env.ts';
import type { TenantState } from '../../db.ts';
import { provisionWithRetry, requestProvisioning } from '../../provisioning/provision.ts';
import type { MigrationDeps } from '../orchestrator.ts';

/**
 * Ambiente dos testes da US2 (REQ-TEN-061): MySQL real, tenants sintéticos provisionados de verdade
 * na baseline do `catalog` v1, e as migrações do domínio de teste (fixtures/catalog: v1 e v2 `note`).
 * Migrações extras dos cenários (contract, falha real) entram em memória com `memMigration`.
 */
export interface MigrationEnv extends RegistryEnv {
  /** Migrações do `catalog` do repositório de teste (v1, v2). */
  readonly catalog: readonly LoadedMigration[];
  /** Provisiona N tenants sintéticos (determinísticos pela semente) e devolve os ids em ordem. */
  seed(n: number, seed?: number): Promise<string[]>;
  deps(over?: Partial<MigrationDeps>): MigrationDeps;
  stateOf(tenantId: string): Promise<{ state: TenantState; state_reason: string | null }>;
  versionOf(tenantId: string, domain?: string): Promise<number>;
  columnsOf(tenantId: string, table: string): Promise<string[]>;
}

export async function startMigrationEnv(): Promise<MigrationEnv> {
  const env = await startRegistry({ catalogUpTo: 1 });
  const catalog = tenantMigrationsOf(await loadDomainMigrations(FIXTURES_DIR, 'catalog'));
  return {
    ...env,
    catalog,
    async seed(n, seed = 2002) {
      const tenants = generateTenants(n, seed);
      // 4 por vez: o provisionamento abre um pool por passo, e muitos connects simultâneos pelo
      // encaminhamento de porta do Docker Desktop estouram o connectTimeout.
      for (let i = 0; i < tenants.length; i += 4) {
        await Promise.all(
          tenants.slice(i, i + 4).map(async (t) => {
            const req = await requestProvisioning(env.db, { tenantId: t.tenant_id, idempotencyKey: newId(), synthetic: true, actor: { type: 'sre', id: 'test' }, correlationId: newId() });
            const out = await provisionWithRetry({ db: env.db, migrator: env.admin, baselines: env.baselines, backoffMs: 1 }, req.request_id);
            if (out !== 'succeeded') throw new Error(`provisionamento de ${t.tenant_id}: ${out}`);
          }),
        );
      }
      return tenants.map((t) => t.tenant_id).sort((a, b) => Buffer.compare(uuidToBin(a), uuidToBin(b)));
    },
    deps: (over = {}) => ({ db: env.db, migrator: env.admin, migrations: catalog, environment: 'test', actor: { type: 'sre', id: 'test' }, parallelism: 8, ...over }),
    async stateOf(tenantId) {
      return env.db.selectFrom('tenancy_tenant').select(['state', 'state_reason']).where('tenant_id', '=', uuidToBin(tenantId)).executeTakeFirstOrThrow();
    },
    async versionOf(tenantId, domain = 'catalog') {
      const r = await env.db.selectFrom('tenancy_tenant_domain_version').select('version').where('tenant_id', '=', uuidToBin(tenantId)).where('domain', '=', domain).executeTakeFirst();
      return Number(r?.version ?? 0);
    },
    async columnsOf(tenantId, table) {
      const r = await sql<{ c: string }>`SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ${schemaNameFor(tenantId)} AND TABLE_NAME = ${table} ORDER BY ORDINAL_POSITION`.execute(env.root);
      return r.rows.map((x) => x.c);
    },
  };
}

/** Migração em memória do `catalog` (cenários de teste). O checksum é fixo por nome. */
export function memMigration(o: {
  readonly version: number;
  readonly name: string;
  readonly phase: Phase;
  readonly up: (db: MigrationDb) => Promise<void>;
  readonly down: (db: MigrationDb) => Promise<void>;
}): LoadedMigration {
  const name = `${String(o.version).padStart(4, '0')}_${o.name}`;
  return {
    domain: 'catalog',
    version: o.version,
    name,
    file: `(memória)/${name}.ts`,
    phase: o.phase,
    space: 'tenant',
    checksum: Buffer.from(name.padEnd(32, '_').slice(0, 32)).toString('hex'),
    appendOnly: [],
    up: o.up,
    down: o.down,
  };
}

/** `ALTER TABLE catalog_service ADD/DROP COLUMN <col>` online (expand ou contract). */
export function columnMigration(version: number, column: string, phase: Phase = 'expand', direction: 'add' | 'drop' = 'add', trace?: string[]): LoadedMigration {
  const add = sql.raw(`ALTER TABLE catalog_service ADD COLUMN ${column} VARCHAR(20) NULL, ALGORITHM=INSTANT`);
  const drop = sql.raw(`ALTER TABLE catalog_service DROP COLUMN ${column}, ALGORITHM=INSTANT`);
  return memMigration({
    version,
    name: `${direction}_${column}`,
    phase,
    up: async (db) => void (await (direction === 'add' ? add : drop).execute(db)),
    down: async (db) => {
      trace?.push(`${version}`);
      await (direction === 'add' ? drop : add).execute(db);
    },
  });
}

export const resultsOf = async (env: RegistryEnv, runId: string) =>
  (await env.db.selectFrom('tenancy_migration_tenant_result').selectAll().where('run_id', '=', uuidToBin(runId)).execute()).map((r) => ({ ...r, tenant_id: binToUuid(r.tenant_id) }));

export const runRow = async (env: RegistryEnv, runId: string) => env.db.selectFrom('tenancy_migration_run').selectAll().where('run_id', '=', uuidToBin(runId)).executeTakeFirstOrThrow();

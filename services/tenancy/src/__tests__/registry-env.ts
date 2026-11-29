import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import {
  applyPending,
  applyTableGrants,
  db,
  ensureDomainUser,
  ensureSchema,
  generateBaseline,
  loadDomainMigrations,
  tenantMigrationsOf,
  type Baseline,
  type DbAccess,
} from '@koovela/migrations';
import { createTenancyDb } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import type { TenancyDb } from '../db.ts';

/**
 * Ambiente de integração do `tenancy` (REQ-TEN-061): MySQL real, registro em `koovela_platform`
 * aplicado pelo executor, credencial própria `svc_tenancy` com grants por tabela e a baseline do
 * domínio de teste `catalog` (fixtures/), para o provisionamento criar tabelas de verdade.
 */
const SERVICES = fileURLToPath(new URL('../../../', import.meta.url));
const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));

export interface RegistryEnv {
  readonly mysql: StartedMySqlContainer;
  readonly admin: DbAccess;
  readonly root: Kysely<unknown>;
  readonly db: Kysely<TenancyDb>;
  readonly baselines: readonly Baseline[];
  stop(): Promise<void>;
}

export interface RegistryOptions {
  /** Baseline do `catalog` só até esta versão: os tenants nascem atrás e a US2 migra o resto. */
  readonly catalogUpTo?: number;
}

export const FIXTURES_DIR = FIXTURES;

export async function startRegistry(opts: RegistryOptions = {}): Promise<RegistryEnv> {
  const mysql = await startMysql();
  const admin = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = db(admin);
  await ensureDomainUser(root, 'tenancy', 'svc_tenancy', 'pt');
  const registry = (await loadDomainMigrations(SERVICES, 'tenancy')).filter((m) => m.space === 'koovela_platform');
  await ensureSchema(root, 'koovela_platform');
  await applyPending(admin, 'koovela_platform', registry);
  await applyTableGrants(root, 'koovela_platform', { domains: ['tenancy', 'platform'], appendOnly: new Set(registry.flatMap((m) => m.appendOnly)) });
  const catalog = tenantMigrationsOf(await loadDomainMigrations(FIXTURES, 'catalog')).filter((m) => m.version <= (opts.catalogUpTo ?? Infinity));
  const baselines = [await generateBaseline(admin, 'koovela_baseline_catalog', catalog)];

  process.env.MYSQL_USER_TENANCY = 'svc_tenancy';
  process.env.MYSQL_PASSWORD_TENANCY = 'pt';
  const tdb = createTenancyDb<TenancyDb>({ domain: 'tenancy', host: admin.host, port: admin.port, poolSize: 20 });
  return {
    mysql,
    admin,
    root,
    db: tdb.global('koovela_platform'),
    baselines,
    async stop() {
      await tdb.destroy();
      await root.destroy();
      await mysql.stop();
    },
  };
}

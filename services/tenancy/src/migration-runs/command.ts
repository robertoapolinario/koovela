import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BASELINES, db as migratorDb, ensureDomainUser, loadAllMigrations, migrateGlobals, tenantMigrationsOf, type DbAccess, type GlobalSpaceResult } from '@koovela/migrations';
import { domainDbCredentials, loadKeys, optionalDomainDbCredentials } from '@koovela/platform-config';
import { newId } from '@koovela/platform-outbox';
import { createTenancyDb } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import { ensureSyntheticTenants, listTenants, type SeedResult, type TenantListItem } from '../lifecycle/seed.ts';
import { withDataHostEngine } from '../restore/host.ts';
import { requestRestore, runRestore, type RestoreView } from '../restore/restore.ts';
import { approveRestore, discardRestore } from '../restore/swap.ts';
import { verifyTenants, type Drift } from '../verify/verify.ts';
import type { Actor } from '../lifecycle/state-machine.ts';
import { planMigrations, runMigrations, type MigrationDeps, type MigrationPlanView, type RunSummary } from './orchestrator.ts';
import { reprocessRun } from './reprocess.ts';
import { rollbackRun } from './rollback.ts';
import { InjectedMigrationFailure } from './tenant-result.ts';

/**
 * Entrada do executor pela linha de comando (`pnpm koovela migrate`, T047) e pelo passo de release
 * (`infra/deploy/release.sh`, T049): monta as dependências do orquestrador a partir da configuração
 * (credencial do executor, credencial do `tenancy`, paralelismo, tempo limite, canário) e as
 * migrações de schema de tenant de todos os domínios em `services/`.
 */
export const SERVICES_DIR = fileURLToPath(new URL('../../../', import.meta.url));

export interface MigrateRequest {
  readonly domain?: string | undefined;
  /** Deixa a `contract` bloqueada para a execução seguinte (passo de release antes da troca). */
  readonly deferBlockedContracts?: boolean | undefined;
  /** Id técnico de quem iniciou (nunca e-mail; data-model.md `migration_run.started_by`). */
  readonly operator: string;
  /** Só em local/test: força a falha de um tenant (quickstart §3). */
  readonly injectFailureTenant?: string | undefined;
}

export interface MigrationRunner {
  /** Só os espaços globais (`--globals`, T066). */
  globals(): Promise<readonly GlobalSpaceResult[]>;
  plan(r: MigrateRequest): Promise<MigrationPlanView>;
  apply(r: MigrateRequest): Promise<RunSummary>;
  reprocess(runId: string, r: MigrateRequest): Promise<RunSummary>;
  rollback(runId: string, r: MigrateRequest): Promise<RunSummary>;
  close(): Promise<void>;
}

export class FaultInjectionForbidden extends Error {
  readonly code = 'migration_fault_injection_forbidden';
  constructor(env: string) {
    super(`--inject-failure-tenant só vale em local e test (ambiente: ${env})`);
  }
}

export async function openMigrationRunner(overrides: Partial<MigrationDeps> = {}): Promise<MigrationRunner> {
  const cfg = loadKeys([
    'KOOVELA_ENV',
    'MYSQL_HOST',
    'MYSQL_PORT',
    'MYSQL_MIGRATOR_USER',
    'MYSQL_MIGRATOR_PASSWORD',
    'MIGRATION_PARALLELISM',
    'MIGRATION_TENANT_TIMEOUT_MS',
    'MIGRATION_CANARY_PCT',
  ]);
  const parallelism = overrides.parallelism ?? cfg.MIGRATION_PARALLELISM;
  const migrator: DbAccess = { host: cfg.MYSQL_HOST, port: cfg.MYSQL_PORT, user: cfg.MYSQL_MIGRATOR_USER ?? 'koovela_migrator', password: cfg.MYSQL_MIGRATOR_PASSWORD ?? '' };
  const tenancy = createTenancyDb<TenancyDb>({ domain: 'tenancy', host: cfg.MYSQL_HOST, port: cfg.MYSQL_PORT, poolSize: parallelism + 4 });
  const all = await loadAllMigrations(SERVICES_DIR);
  const migrations = tenantMigrationsOf(all);
  const domains = readdirSync(SERVICES_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  /** Globais primeiro (T066), com a credencial do `tenancy` e dos demais domínios configurados garantidas. */
  const globals = async () => {
    const results = await migrateGlobals(migrator, all, { domains });
    const admin = migratorDb(migrator);
    try {
      const cred = domainDbCredentials('tenancy');
      await ensureDomainUser(admin, 'tenancy', cred.user, cred.password);
      for (const domain of new Set(['gateway', ...domains])) {
        if (domain === 'tenancy') continue;
        const extra = optionalDomainDbCredentials(domain);
        if (extra) await ensureDomainUser(admin, domain, extra.user, extra.password);
      }
    } finally {
      await admin.destroy();
    }
    return results;
  };
  const deps = (r: MigrateRequest): MigrationDeps => {
    if (r.injectFailureTenant && !['local', 'test'].includes(cfg.KOOVELA_ENV)) throw new FaultInjectionForbidden(cfg.KOOVELA_ENV);
    const actor: Actor = { type: 'sre', id: r.operator };
    return {
      db: tenancy.global('koovela_platform'),
      migrator,
      migrations,
      globals: async () => void (await globals()),
      environment: cfg.KOOVELA_ENV,
      actor,
      parallelism,
      tenantTimeoutMs: cfg.MIGRATION_TENANT_TIMEOUT_MS,
      canaryPercent: cfg.MIGRATION_CANARY_PCT,
      ...(r.injectFailureTenant
        ? {
            fault: (tenantId: string) => {
              if (tenantId === r.injectFailureTenant) throw new InjectedMigrationFailure();
            },
          }
        : {}),
      ...overrides,
    };
  };
  return {
    globals,
    plan: (r) => planMigrations(deps(r), { domain: r.domain }),
    apply: (r) => runMigrations(deps(r), { domain: r.domain, deferBlockedContracts: r.deferBlockedContracts }),
    reprocess: (runId, r) => reprocessRun(deps(r), runId),
    rollback: (runId, r) => rollbackRun(deps(r), runId),
    close: () => tenancy.destroy(),
  };
}

/** `tenant seed` e `tenant list` (T067), com a credencial do executor, como o `migrate`. */
export interface TenantOps {
  seed(tenantIds: readonly string[], operator: string): Promise<SeedResult>;
  list(): Promise<TenantListItem[]>;
  /** Restaura no host de dados (T079): `dumpDir` é o dump do dia já restaurado do restic. */
  restore(tenantId: string, point: Date, dumpDir: string): Promise<RestoreView>;
  approve(restoreId: string, operator: string, justification: string): Promise<RestoreView>;
  discard(restoreId: string): Promise<RestoreView>;
  /** Verificação dos schemas (T081), a mesma do job diário. */
  verify(): Promise<Drift[]>;
  close(): Promise<void>;
}

export class SyntheticTenantsForbidden extends Error {
  readonly code = 'tenancy.synthetic_forbidden';
  constructor() {
    super('tenants sintéticos só em local, test e dev');
  }
}

export async function openTenantOps(): Promise<TenantOps> {
  const cfg = loadKeys(['KOOVELA_ENV', 'MYSQL_HOST', 'MYSQL_PORT', 'MYSQL_MIGRATOR_USER', 'MYSQL_MIGRATOR_PASSWORD', 'MYSQL_ROOT_PASSWORD', 'RESTORE_TOOLS_IMAGE', 'RESTORE_MYSQL_CONTAINER']);
  const migrations = tenantMigrationsOf(await loadAllMigrations(SERVICES_DIR));
  const migrator: DbAccess = { host: cfg.MYSQL_HOST, port: cfg.MYSQL_PORT, user: cfg.MYSQL_MIGRATOR_USER ?? 'koovela_migrator', password: cfg.MYSQL_MIGRATOR_PASSWORD ?? '' };
  const tenancy = createTenancyDb<TenancyDb>({ domain: 'tenancy', host: cfg.MYSQL_HOST, port: cfg.MYSQL_PORT, poolSize: 8 });
  const db = tenancy.global('koovela_platform');
  return {
    async seed(tenantIds, operator) {
      if (cfg.KOOVELA_ENV === 'production') throw new SyntheticTenantsForbidden();
      return ensureSyntheticTenants({ db, migrator, baselines: BASELINES, actor: { type: 'sre', id: operator } }, tenantIds);
    },
    list: () => listTenants(db),
    async restore(tenantId, point, dumpDir) {
      if (!cfg.RESTORE_TOOLS_IMAGE || !cfg.MYSQL_ROOT_PASSWORD) throw Object.assign(new Error('restauração só no host de dados: exige RESTORE_TOOLS_IMAGE e MYSQL_ROOT_PASSWORD'), { code: 'restore_not_configured' });
      const req = await requestRestore(db, { tenantId, point });
      const opts = { toolsImage: cfg.RESTORE_TOOLS_IMAGE, mainContainer: cfg.RESTORE_MYSQL_CONTAINER, mainPassword: cfg.MYSQL_ROOT_PASSWORD, dumpDir };
      return withDataHostEngine(opts, (engine) => runRestore({ db, engine, migrator, migrations }, req.restore_id));
    },
    approve: (restoreId, operator, justification) =>
      approveRestore({ db, migrator, migrations }, { restoreId, approvedBy: operator, justification, ip: 'cli', requestId: newId(), correlationId: newId() }),
    discard: (restoreId) => discardRestore(db, restoreId),
    verify: () => verifyTenants({ db, migrator, migrations }),
    close: () => tenancy.destroy(),
  };
}

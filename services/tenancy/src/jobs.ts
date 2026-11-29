import type { Kysely } from 'kysely';
import { tenantMigrationsOf, type LoadedMigration } from '@koovela/migrations';
import type { DomainJob } from '@koovela/platform-runtime';
import type { TenancyDb } from './db.ts';
import { migratorFromConfig } from './provisioning/job.ts';
import { cleanupRestores } from './restore/cleanup.ts';
import { verifyTenants } from './verify/verify.ts';

/**
 * Tarefas diárias do `tenancy` no `workers` (spec 002): verificação dos schemas (T081; REQ-TEN-054)
 * e limpeza das cópias de restauração vencidas (T078). As migrações vêm embutidas no bundle.
 */
const DAY = 86_400_000;
const bundled = async (): Promise<LoadedMigration[]> =>
  tenantMigrationsOf(((await import('@koovela/migrations/bundled')) as { BUNDLED_MIGRATIONS: readonly LoadedMigration[] }).BUNDLED_MIGRATIONS);

export const tenancyJobs: readonly DomainJob[] = [
  {
    name: 'verify',
    everyMs: DAY,
    run: async (db: Kysely<TenancyDb>) => {
      const drifts = await verifyTenants({ db, migrator: migratorFromConfig(), migrations: await bundled() });
      return drifts.length;
    },
  },
  {
    name: 'restore-cleanup',
    everyMs: DAY,
    run: (db: Kysely<TenancyDb>) => cleanupRestores(db, migratorFromConfig()),
  },
];

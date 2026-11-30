import type { Kysely } from 'kysely';
import { tenantMigrationsOf, type LoadedMigration } from '@koovela/migrations';
import type { DomainJob } from '@koovela/platform-runtime';
import type { TenancyDb } from './db.ts';
import { migratorFromConfig } from './provisioning/job.ts';
import { cleanupRestores } from './restore/cleanup.ts';
import { verifyTenants } from './verify/verify.ts';
import { purgeOrphanReservations } from './slugs/registry.ts';
import { flushVisits, redisCounter } from './public/visits.ts';
import { sharedRedis } from './redis.ts';
import { sharedSpaces } from './tenant-db.ts';

/**
 * Tarefas diárias do `tenancy` no `workers` (spec 002): verificação dos schemas (T081; REQ-TEN-054)
 * e limpeza das cópias de restauração vencidas (T078). As migrações vêm embutidas no bundle.
 */
const DAY = 86_400_000;
const bundled = async (): Promise<LoadedMigration[]> =>
  tenantMigrationsOf(((await import('@koovela/migrations/bundled')) as { BUNDLED_MIGRATIONS: readonly LoadedMigration[] }).BUNDLED_MIGRATIONS);

export const tenancyJobs: readonly DomainJob[] = [
  {
    // Spec 005 (T013; research R2): reservas de slug sem negócio há mais de 30 min.
    name: 'slug-orphans',
    everyMs: 10 * 60_000,
    run: async () => (await purgeOrphanReservations(sharedSpaces())).length,
  },
  {
    // Spec 005 (T050; research R10): contadores de visita do Redis → tenancy_page_visit_daily.
    name: 'page-visits-flush',
    everyMs: 60 * 60_000,
    run: async () => flushVisits(redisCounter((await sharedRedis()) as never), sharedSpaces()),
  },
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

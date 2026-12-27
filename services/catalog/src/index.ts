import type { DomainModule } from '@koovela/platform-runtime';
import { branchClonedConsumer } from './branches/on-branch-cloned.ts';
import { tenancySyncConsumer } from './business-ref.ts';
import { stepChangedConsumer } from './combos/on-step-changed.ts';
import { appointmentServiceUsedConsumer } from './services/on-appointment-scheduled.ts';
import { DOMAIN as name } from './domain.ts';
import { catalogTenantOutboxRelay } from './events.ts';
import { catalogPlugin as plugin } from './plugin.ts';
import { catalogJobs } from './versions/activate-job.ts';

export * from './domain.ts';
export { catalogPlugin, type CatalogPluginOptions } from './plugin.ts';
export { spacesFrom, sharedSpaces, type CatalogSpaces } from './tenant-db.ts';
export type { CatalogGlobalDb, CatalogTenantDb } from './db.ts';
export type { BusinessRef, BranchRef, TenancyFallback } from './business-ref.ts';
export const migrationsDir = new URL('../migrations/', import.meta.url);

/** Módulo do domínio `catalog` carregado por `core` e `workers` (`KOOVELA_DOMAINS`). */
export const domainModule: DomainModule = {
  name,
  // Sugestões e auditoria de back-office em `koovela_platform`; catálogo por tenant em `t_<hex32>`.
  database: 'koovela_platform',
  plugin,
  hasOutbox: true,
  consumers: [tenancySyncConsumer(), branchClonedConsumer(), stepChangedConsumer(), appointmentServiceUsedConsumer()],
  jobs: catalogJobs,
  extraRelay: catalogTenantOutboxRelay(),
};

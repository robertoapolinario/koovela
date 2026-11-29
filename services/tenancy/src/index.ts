import type { DomainModule } from '@koovela/platform-runtime';
import { DOMAIN as name } from './domain.ts';
import { tenancyPlugin as plugin } from './plugin.ts';
import { opsActionConsumer } from './admin/actions-job.ts';
import { stateCacheConsumer } from './lifecycle/events.ts';
import { tenancyJobs } from './jobs.ts';
import { fraudActionConsumer } from './lifecycle/suspension.ts';
import { provisioningConsumer } from './provisioning/job.ts';

export * from './domain.ts';
export { tenancyPlugin } from './plugin.ts';
export { exportActions, toAuditRecord, type AuditRecordV1 } from './ops-log.ts';
export * from './migration-runs/index.ts';
export type { SeedResult, TenantListItem } from './lifecycle/seed.ts';
export type { RestoreView } from './restore/restore.ts';
export type { Drift } from './verify/verify.ts';
export { suspendLagging, laggingTenants, VERSION_LAG_REASON } from './lifecycle/version-lag.ts';
export const migrationsDir = new URL('../migrations/', import.meta.url);

export const domainModule: DomainModule = {
  name,
  // Tabelas `tenancy_*` no espaço compartilhado (research R1; data-model §1).
  database: 'koovela_platform',
  plugin,
  hasOutbox: true,
  consumers: [provisioningConsumer(), stateCacheConsumer(), opsActionConsumer(), fraudActionConsumer()],
  jobs: tenancyJobs,
};

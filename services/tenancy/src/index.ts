import type { DomainModule } from '@koovela/platform-runtime';
import { DOMAIN as name } from './domain.ts';
import { tenancyPlugin as plugin } from './plugin.ts';
import { opsActionConsumer } from './admin/actions-job.ts';
import { stateCacheConsumer } from './lifecycle/events.ts';
import { tenancyJobs } from './jobs.ts';
import { fraudActionConsumer } from './lifecycle/suspension.ts';
import { provisioningConsumer } from './provisioning/job.ts';
import { catalogReadinessTopology, onboardingConsumer, readinessConsumer, slugProjectionConsumer, workforceReadinessTopology } from './business-consumers.ts';
import { geocoderFromConfig } from './business-api.ts';
import { cryptoFor } from './crypto.ts';
import { identityOwnerGranter } from './onboarding/owner.ts';
import { tenantOutboxRelay } from './outbox/tenant-relay.ts';
import { sharedRedis } from './redis.ts';
import { sharedSpaces } from './tenant-db.ts';

const onboardingDeps = async () => ({ spaces: sharedSpaces(), crypto: await cryptoFor(sharedSpaces().platform), geocoder: geocoderFromConfig(), grantOwner: identityOwnerGranter() });
const dropSlugCache = async () => {
  const r = await sharedRedis();
  return async (keys: string[]) => (keys.length ? r.unlink(...keys) : 0);
};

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
  consumers: [
    provisioningConsumer(),
    stateCacheConsumer(),
    opsActionConsumer(),
    fraudActionConsumer(),
    // Spec 005: onboarding, projeção de slugs e prontidão de publicação.
    onboardingConsumer(onboardingDeps),
    slugProjectionConsumer(sharedSpaces, dropSlugCache),
    readinessConsumer(catalogReadinessTopology, sharedSpaces),
    readinessConsumer(workforceReadinessTopology, sharedSpaces),
  ],
  jobs: tenancyJobs,
  // Spec 005 (research R14): outbox de cada schema de tenant.
  extraRelay: tenantOutboxRelay(),
};

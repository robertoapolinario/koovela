import type { DomainModule } from '@koovela/platform-runtime';
import { affectedTenancyConsumer, affectedWorkforceConsumer } from './agenda/affected.ts';
import { sweepPendingRecordsForTenant } from './agenda/pending-records.ts';
import { availabilitySummaryJob } from './availability/summary.ts';
import { expireAppointmentDrafts } from './appointments/expire.ts';
import { blockConflictConsumer } from './appointments/hooks.ts';
import { consumerDeactivatedConsumer } from './appointments/on-consumer-deactivated.ts';
import { paymentApprovedConsumer } from './appointments/on-payment-approved.ts';
import { packageSessionsConsumer } from './appointments/package-sessions.ts';
import { redisFreeTimeCache } from './cache/free-time-cache.ts';
import { schedulingInvalidationConsumers } from './cache/invalidate.ts';
import { DOMAIN } from './domain.ts';
import { listTenantIdsFromSchemata, schedulingTenantOutboxRelay } from './events.ts';
import { checkDoubleBookingInvariants } from './invariants/double-booking-check.ts';
import { checkAndRepairOrphanCells } from './maintenance/partitions.ts';
import { expireOverdueHolds } from './occupancy/expire-holds.ts';
import { schedulingPlugin as plugin, workerPorts } from './plugin.ts';
import { autoAcceptExpiredDisputesJob } from './policy/disputes.ts';
import { policyBusinessCreatedConsumer } from './policy/on-business-created.ts';
import { policyNoShowConsumer } from './policy/on-no-show.ts';
import { consumerIndexAppointmentsConsumer, consumerIndexTenancyConsumer } from './projections/consumer-index.ts';
import { sharedRedis } from './redis.ts';
import { seriesConflictDeadlineJob } from './series/conflict-deadline.ts';
import { seriesDepositChargeJob } from './series/deposit-charge.ts';
import {
  seriesCatalogConsumer,
  seriesPaymentsConsumer,
  seriesPolicyConsumer,
  seriesPolicyEffectiveJob,
  seriesWorkforceConsumer,
} from './series/on-events.ts';
import { seriesLifecycleJob, seriesMaterializeJob, seriesRenewalConsumer } from './series/runtime.ts';
import { offerOptinConsumerDeactivatedConsumer } from './idle/optin.ts';
import { idleScanJob } from './idle/scanner.ts';
import { offerRoundsJob, slotFreedConsumers, type OffersRuntimeDeps } from './offers/detector.ts';
import { flagsLoaded, releaseIdleFromSnapshot, releaseWaitlistFromSnapshot } from './release-flag.ts';
import { sharedSpaces } from './tenant-db.ts';
import { waitlistAutoCloseConsumer, waitlistConsumerDeactivatedConsumer, waitlistExpireJob } from './waitlist/runtime.ts';

export { schedulingPlugin } from './plugin.ts';
export { DOMAIN, SCHEDULING_EXCHANGE } from './domain.ts';
export type { SchedulingGlobalDb, SchedulingProjectionsDb, SchedulingTenantDb } from './db.ts';

const getCache = () => redisFreeTimeCache(() => sharedRedis().catch(() => null));
let ports: ReturnType<typeof workerPorts> | undefined;
const getPorts = () => (ports ??= workerPorts());

let waitlistOn: ReturnType<typeof releaseWaitlistFromSnapshot> | undefined;
const offers: OffersRuntimeDeps = {
  spaces: sharedSpaces,
  ports: getPorts,
  cache: getCache,
  released: async (tenantId) => {
    waitlistOn ??= releaseWaitlistFromSnapshot();
    await flagsLoaded();
    return waitlistOn({ tenantId });
  },
};

let idleOn: ReturnType<typeof releaseIdleFromSnapshot> | undefined;
const idleReleased = async (tenantId: string): Promise<boolean> => {
  idleOn ??= releaseIdleFromSnapshot();
  await flagsLoaded();
  return idleOn({ tenantId });
};

export const domainModule: DomainModule = {
  name: DOMAIN,
  database: 'koovela_platform',
  plugin,
  // Global: só a trilha dos limites do horário ocioso; o resto sai do outbox de cada tenant.
  hasOutbox: true,
  consumers: [
    ...schedulingInvalidationConsumers(sharedSpaces, getCache),
    consumerIndexAppointmentsConsumer(sharedSpaces),
    consumerIndexTenancyConsumer(sharedSpaces),
    affectedWorkforceConsumer(sharedSpaces),
    affectedTenancyConsumer(sharedSpaces),
    consumerDeactivatedConsumer(sharedSpaces, getCache),
    blockConflictConsumer(sharedSpaces),
    paymentApprovedConsumer(sharedSpaces, getCache),
    policyNoShowConsumer(sharedSpaces, () => getPorts().tenancy),
    policyBusinessCreatedConsumer(sharedSpaces),
    seriesRenewalConsumer(sharedSpaces, getPorts, getCache),
    packageSessionsConsumer(getPorts),
    seriesPaymentsConsumer(sharedSpaces, getPorts, getCache),
    seriesWorkforceConsumer(sharedSpaces),
    seriesCatalogConsumer(sharedSpaces, getPorts, getCache),
    seriesPolicyConsumer(sharedSpaces, getPorts, getCache),
    waitlistAutoCloseConsumer(sharedSpaces),
    waitlistConsumerDeactivatedConsumer(sharedSpaces),
    offerOptinConsumerDeactivatedConsumer(sharedSpaces),
    ...slotFreedConsumers(offers),
  ],
  jobs: [
    seriesMaterializeJob(sharedSpaces, getPorts, getCache),
    seriesConflictDeadlineJob(sharedSpaces),
    seriesDepositChargeJob(sharedSpaces, getPorts),
    seriesLifecycleJob(sharedSpaces, getPorts, getCache),
    seriesPolicyEffectiveJob(sharedSpaces, getPorts, getCache),
    waitlistExpireJob(sharedSpaces),
    autoAcceptExpiredDisputesJob(sharedSpaces),
    availabilitySummaryJob(sharedSpaces, getPorts, getCache),
    offerRoundsJob(offers),
    idleScanJob({ ...offers, released: idleReleased, waitlistOn: offers.released }),
    {
      name: 'expire-holds',
      everyMs: 30_000,
      run: async (db) => {
        const tenantIds = await listTenantIdsFromSchemata(200, 0, db);
        const spaces = sharedSpaces();
        const cache = getCache();
        let total = 0;
        for (const tid of tenantIds) {
          total += await expireOverdueHolds({ tenant: spaces.tenant(tid), projections: spaces.projections, cache }, tid).catch((e: { code?: string }) => {
            if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return 0;
            throw e;
          });
        }
        return total;
      },
    },
    {
      name: 'expire-appointment-drafts',
      everyMs: 30_000,
      run: async (db) => {
        const tenantIds = await listTenantIdsFromSchemata(200, 0, db);
        const spaces = sharedSpaces();
        const cache = getCache();
        let total = 0;
        for (const tid of tenantIds) {
          total += await expireAppointmentDrafts(
            { tenant: spaces.tenant(tid), projections: spaces.projections, cache },
            tid,
          ).catch((e: { code?: string }) => {
            if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return 0;
            throw e;
          });
        }
        return total;
      },
    },
    {
      name: 'pending-records-sweep',
      everyMs: 900_000,
      run: async (db) => {
        const tenantIds = await listTenantIdsFromSchemata(200, 0, db);
        const spaces = sharedSpaces();
        let total = 0;
        for (const tid of tenantIds) {
          total += await sweepPendingRecordsForTenant({ tenant: spaces.tenant(tid) }).catch((e: { code?: string }) => {
            if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return 0;
            throw e;
          });
        }
        return total;
      },
    },
    {
      name: 'orphan-cells-check',
      everyMs: 86_400_000,
      run: async (db) => {
        const tenantIds = await listTenantIdsFromSchemata(200, 0, db);
        const spaces = sharedSpaces();
        let repaired = 0;
        for (const tid of tenantIds) {
          const res = await checkAndRepairOrphanCells(spaces.tenant(tid)).catch((e: { code?: string }) => {
            if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') {
              return { orphanProfCellsRemoved: 0, orphanResourceCellsRemoved: 0 };
            }
            throw e;
          });
          repaired += res.orphanProfCellsRemoved + res.orphanResourceCellsRemoved;
        }
        return repaired;
      },
    },
    {
      name: 'double-booking-invariant-check',
      everyMs: 300_000,
      run: async (db) => {
        const tenantIds = await listTenantIdsFromSchemata(200, 0, db);
        const spaces = sharedSpaces();
        let count = 0;
        for (const tid of tenantIds) {
          const violations = await checkDoubleBookingInvariants(spaces.tenant(tid), tid).catch((e: { code?: string }) => {
            if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return [];
            throw e;
          });
          count += violations.length;
        }
        return count;
      },
    },
  ],
  extraRelay: schedulingTenantOutboxRelay(),
};

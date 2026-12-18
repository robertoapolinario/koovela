import { loadKeys } from '@koovela/platform-config';
import type { DomainModule } from '@koovela/platform-runtime';
import { affectedTenancyConsumer, affectedWorkforceConsumer } from './agenda/affected.ts';
import { sweepPendingRecordsForTenant } from './agenda/pending-records.ts';
import { expireAppointmentDrafts } from './appointments/expire.ts';
import { blockConflictConsumer } from './appointments/hooks.ts';
import { consumerDeactivatedConsumer } from './appointments/on-consumer-deactivated.ts';
import { paymentApprovedConsumer } from './appointments/on-payment-approved.ts';
import { packageSessionsConsumer } from './appointments/package-sessions.ts';
import { redisFreeTimeCache } from './cache/free-time-cache.ts';
import { schedulingInvalidationConsumers } from './cache/invalidate.ts';
import { defaultPorts, type SchedulingPorts } from './clients/index.ts';
import { DOMAIN } from './domain.ts';
import { listTenantIdsFromSchemata, schedulingTenantOutboxRelay } from './events.ts';
import { checkDoubleBookingInvariants } from './invariants/double-booking-check.ts';
import { checkAndRepairOrphanCells } from './maintenance/partitions.ts';
import { expireOverdueHolds } from './occupancy/expire-holds.ts';
import { schedulingPlugin as plugin } from './plugin.ts';
import { consumerIndexAppointmentsConsumer, consumerIndexTenancyConsumer } from './projections/consumer-index.ts';
import { sharedRedis } from './redis.ts';
import { sharedSpaces } from './tenant-db.ts';

export { schedulingPlugin } from './plugin.ts';
export { DOMAIN, SCHEDULING_EXCHANGE } from './domain.ts';
export type { SchedulingGlobalDb, SchedulingProjectionsDb, SchedulingTenantDb } from './db.ts';

let workerPorts: SchedulingPorts | undefined;
/** Portas do processo `workers`: só o necessário aos consumidores (pagamentos para as sessões de pacote). */
const getWorkerPorts = (): SchedulingPorts => {
  if (workerPorts) return workerPorts;
  const c = loadKeys(['CORE_URL', 'PAYMENTS_SERVICE_TOKEN']) as Record<string, string | undefined>;
  workerPorts = defaultPorts({ coreBaseUrl: c.CORE_URL ?? 'http://127.0.0.1:8080', paymentsToken: () => c.PAYMENTS_SERVICE_TOKEN });
  return workerPorts;
};

const getCache = () => redisFreeTimeCache(() => sharedRedis().catch(() => null));

export const domainModule: DomainModule = {
  name: DOMAIN,
  database: null,
  plugin,
  hasOutbox: false,
  consumers: [
    ...schedulingInvalidationConsumers(sharedSpaces, getCache),
    consumerIndexAppointmentsConsumer(sharedSpaces),
    consumerIndexTenancyConsumer(sharedSpaces),
    affectedWorkforceConsumer(sharedSpaces),
    affectedTenancyConsumer(sharedSpaces),
    consumerDeactivatedConsumer(sharedSpaces, getCache),
    blockConflictConsumer(sharedSpaces),
    paymentApprovedConsumer(sharedSpaces, getCache),
    packageSessionsConsumer(getWorkerPorts),
  ],
  jobs: [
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

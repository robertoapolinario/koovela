import type { DomainModule } from '@koovela/platform-runtime';
import { tenancySyncConsumer } from './branch-hours-view.ts';
import { commissionPaymentsConsumer, commissionSchedulingConsumer } from './commission/entries.ts';
import { DOMAIN } from './domain.ts';
import { listTenantIdsFromSchemata, workforceTenantOutboxRelay } from './events.ts';
import { workforcePlugin as plugin } from './plugin.ts';
import { endDueEngagements } from './professionals/professionals.ts';
import { linkAcceptedInvitesEverywhere, staffJoinedConsumer } from './professionals/invitations.ts';
import { sharedSpaces } from './tenant-db.ts';
import { expirePendingTimeOff } from './time-off/time-off.ts';
import { acceptedInvitationsFromConfig, portsFromConfig } from './wiring.ts';

export { workforcePlugin } from './plugin.ts';
export { DOMAIN, WORKFORCE_EXCHANGE } from './domain.ts';
export type { WorkforceGlobalDb, WorkforceTenantDb } from './db.ts';

export const domainModule: DomainModule = {
  name: DOMAIN,
  database: null,
  plugin,
  hasOutbox: false,
  consumers: [
    tenancySyncConsumer(sharedSpaces, portsFromConfig),
    staffJoinedConsumer(sharedSpaces, acceptedInvitationsFromConfig),
    commissionSchedulingConsumer(sharedSpaces),
    commissionPaymentsConsumer(sharedSpaces),
  ],
  jobs: [
    { name: 'link-accepted-invites', everyMs: 300_000, run: async (db) => linkAcceptedInvitesEverywhere(sharedSpaces(), acceptedInvitationsFromConfig(), db) },
    {
      name: 'end-due-engagements',
      everyMs: 300_000,
      run: async (db) => {
        let ended = 0;
        for (const tid of await listTenantIdsFromSchemata(200, 0, db)) {
          ended += await endDueEngagements({ tenant: sharedSpaces().tenant(tid), identity: () => portsFromConfig().identity }, tid).catch((e: { code?: string }) => {
            if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return 0;
            throw e;
          });
        }
        return ended;
      },
    },
    {
      name: 'expire-time-off',
      everyMs: 300_000,
      run: async (db) => {
        const tenantIds = await listTenantIdsFromSchemata(200, 0, db);
        let expired = 0;
        for (const tid of tenantIds) {
          expired += await expirePendingTimeOff(sharedSpaces().tenant(tid), tid).catch((e: { code?: string }) => {
            if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return 0;
            throw e;
          });
        }
        return expired;
      },
    },
  ],
  extraRelay: workforceTenantOutboxRelay(),
};

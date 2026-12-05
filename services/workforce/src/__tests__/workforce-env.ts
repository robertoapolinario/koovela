import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import {
  applyPending,
  applyTableGrants,
  db,
  ensureDomainUser,
  ensureSchema,
  loadDomainMigrations,
  tenantMigrationsOf,
  type DbAccess,
} from '@koovela/migrations';
import type { ObjectStore } from '@koovela/platform-media';
import { newId } from '@koovela/platform-outbox';
import { createTenancyDb, ACTOR_HEADER, BRANCH_SCOPE_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { upsertBranchHoursView, upsertBranchRef, upsertBusinessRef } from '../branch-hours-view.ts';
import type { Caller } from '../context.ts';
import type { OpeningHoursView, WorkforcePorts } from '../ports.ts';
import { spacesFrom, type WorkforceSpaces } from '../tenant-db.ts';

const SERVICES = fileURLToPath(new URL('../../../', import.meta.url));

export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export const GW_TOKEN = 'g'.repeat(40);
export const SVC_TOKEN = 'w'.repeat(40);

export interface WorkforceEnv {
  readonly mysql: StartedMySqlContainer;
  readonly admin: DbAccess;
  readonly root: Kysely<unknown>;
  readonly spaces: WorkforceSpaces;
  readonly store: ObjectStore & { readonly keys: string[] };
  readonly ports: WorkforcePorts;
  readonly invites: { email: string; role: string; tenantId: string }[];
  readonly revokedRoles: { tenantId: string; personId: string }[];
  provision(tenantId?: string): Promise<string>;
  seedBusiness(
    tenantId: string,
    opts?: {
      readonly businessId?: string;
      readonly slug?: string;
      readonly vertical_code?: string;
      readonly health_restrictions?: boolean;
      readonly price_display?: 'public' | 'never';
      readonly state?: 'draft' | 'published' | 'unpublished';
      readonly branches?: readonly { readonly branch_id?: string; readonly name: string; readonly timezone?: string; readonly hours?: OpeningHoursView }[];
    },
  ): Promise<{ readonly businessId: string; readonly branchIds: readonly string[]; readonly slug: string }>;
  stop(): Promise<void>;
}

export const defaultHours = (timezone = 'America/Sao_Paulo'): OpeningHoursView => ({
  timezone,
  version: 1,
  weekly: [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, intervals: [{ start: '09:00', end: '18:00' }] })).concat([{ weekday: 7, intervals: [] }]),
  exceptions: [],
});

export const ownerCaller = (tenantId: string, accountId = newId()): Caller => ({
  accountId,
  personId: accountId,
  tenantId,
  roles: ['owner'],
  branchScope: null,
  ip: '127.0.0.1',
  requestId: newId(),
  correlationId: newId(),
});

export const ownerHeaders = (tenantId: string, opts: { roles?: string[]; branchScope?: string[]; accountId?: string } = {}) => ({
  [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
  [ACTOR_HEADER]: encodeActor({
    kind: 'staff',
    subject_id: opts.accountId ?? newId(),
    session_id: newId(),
    auth_time: Math.floor(Date.now() / 1000),
    tenant_id: tenantId,
  }),
  [TENANT_HEADER]: tenantId,
  [ROLES_HEADER]: (opts.roles ?? ['owner']).join(','),
  ...(opts.branchScope ? { [BRANCH_SCOPE_HEADER]: opts.branchScope.join(',') } : {}),
});

export async function startWorkforceEnv(): Promise<WorkforceEnv> {
  const mysql = await startMysql();
  const admin: DbAccess = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = db(admin);
  await ensureDomainUser(root, 'workforce', 'svc_workforce', 'pw');

  const all = await loadDomainMigrations(SERVICES, 'workforce');
  const tenantMs = tenantMigrationsOf(all);

  await ensureSchema(root, 'koovela_platform');
  process.env.MYSQL_USER_WORKFORCE = 'svc_workforce';
  process.env.MYSQL_PASSWORD_WORKFORCE = 'pw';

  const resolver = createTenancyDb<unknown>({ domain: 'workforce', host: admin.host, port: admin.port, poolSize: 20 });
  const spaces = spacesFrom(resolver);

  const keys: string[] = [];
  const store: WorkforceEnv['store'] = {
    keys,
    async put(key) {
      keys.push(key);
    },
  };

  const invites: WorkforceEnv['invites'] = [];
  const revokedRoles: WorkforceEnv['revokedRoles'] = [];

  const ports: WorkforcePorts = {
    identity: {
      async inviteStaff(i) {
        invites.push({ email: i.email, role: i.role, tenantId: i.tenantId });
        return { invitation_id: newId(), expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString() };
      },
      async revokeProfessionalRole(i) {
        revokedRoles.push({ tenantId: i.tenantId, personId: i.personId });
        return { revoked: true };
      },
      async resolvePersonId({ accountId }) {
        return accountId;
      },
    },
    tenancy: {
      getBranchHours: async () => defaultHours(),
      getBusinessesSummary: async () => [],
    },
    catalog: {
      getComboStepServiceIds: async () => null,
    },
    appointments: {
      countFutureForProfessional: async () => 0,
      countOnDate: async () => 0,
    },
    psp: {
      recipientStateFor: async ({ engagementKind }) => (engagementKind === 'clt' ? 'split_risk' : 'pending'),
    },
  };

  return {
    mysql,
    admin,
    root,
    spaces,
    store,
    ports,
    invites,
    revokedRoles,
    async provision(tenantId = newId()) {
      const schema = `t_${tenantId.replaceAll('-', '')}`;
      await ensureSchema(root, schema);
      await applyPending(admin, schema, tenantMs);
      await applyTableGrants(root, schema, {
        domains: ['workforce', 'platform'],
        appendOnly: new Set(tenantMs.flatMap((m) => m.appendOnly)),
      });
      return tenantId;
    },
    async seedBusiness(tenantId, opts = {}) {
      const businessId = opts.businessId ?? newId();
      const slug = opts.slug ?? `estab-${businessId.slice(-8)}`;
      const tdb = spaces.tenant(tenantId);
      await upsertBusinessRef(tdb, {
        business_id: businessId,
        slug,
        vertical_code: opts.vertical_code ?? 'hair',
        health_restrictions: opts.health_restrictions ?? false,
        price_display: opts.price_display ?? 'public',
        state: opts.state ?? 'published',
      });
      const brDefs = opts.branches ?? [{ name: 'Unidade Centro', timezone: 'America/Sao_Paulo' }];
      const branchIds: string[] = [];
      for (const br of brDefs) {
        const branchId = br.branch_id ?? newId();
        branchIds.push(branchId);
        await upsertBranchRef(tdb, {
          branch_id: branchId,
          business_id: businessId,
          name: br.name,
          timezone: br.timezone ?? 'America/Sao_Paulo',
          state: 'active',
        });
        await upsertBranchHoursView(tdb, branchId, businessId, br.hours ?? defaultHours(br.timezone ?? 'America/Sao_Paulo'));
      }
      return { businessId, branchIds, slug };
    },
    async stop() {
      await spaces.destroy();
      await root.destroy();
      await mysql.stop();
    },
  };
}

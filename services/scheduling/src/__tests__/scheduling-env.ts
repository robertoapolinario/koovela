import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import type { Kysely } from 'kysely';
import {
  applyPending,
  applyTableGrants,
  db,
  ensureDomainUser,
  ensureSchema,
  globalMigrationsOf,
  loadDomainMigrations,
  tenantMigrationsOf,
  type DbAccess,
} from '@koovela/migrations';
import { newId } from '@koovela/platform-outbox';
import {
  ACTOR_HEADER,
  BRANCH_SCOPE_HEADER,
  createTenancyDb,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
  schemaNameFor,
  TENANT_HEADER,
} from '@koovela/platform-tenancy';
import { startMysql, startRedis, type StartedMySqlContainer, type StartedRedisContainer } from '@koovela/testing/containers';
import type { BusinessSummaryView, OpeningHoursView } from '../clients/tenancy.ts';
import type { ResolvedComboPlan, ResolvedServiceVersion } from '../clients/catalog.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { EligibleProfessionalDto, WorkIntervalDto } from '../clients/workforce.ts';
import type { Caller } from '../context.ts';
import { spacesFrom, type SchedulingSpaces } from '../tenant-db.ts';

const SERVICES = fileURLToPath(new URL('../../../', import.meta.url));

export const GW_TOKEN = 'g'.repeat(40);
export const SVC_TOKEN = 's'.repeat(40);

export interface SeedState {
  tenantState: 'provisioning' | 'active' | 'migration_pending' | 'suspended' | 'archived' | 'provisioning_failed';
  businesses: BusinessSummaryView[];
  businessesByTenant: Map<string, BusinessSummaryView[]>;
  branchHours: Map<string, OpeningHoursView>;
  services: Map<string, ResolvedServiceVersion>;
  combos: Map<string, ResolvedComboPlan>;
  invisiblePublicItems: Set<string>;
  eligibleByBranchItem: Map<string, EligibleProfessionalDto[]>;
  workIntervalsByProBranch: Map<string, { version: string; intervals: WorkIntervalDto[] }>;
  timeOffByPro: Map<string, { time_off_id: string; starts_at: string; ends_at: string; kind: string; state: 'approved' | 'direct' }[]>;
  phoneToConsumerId: Map<string, string>;
  preRegisteredConsumers: Map<string, { name: string; phone: string }>;
}

export interface SchedulingEnv {
  readonly mysql: StartedMySqlContainer;
  readonly redisContainer: StartedRedisContainer | null;
  readonly redis: Redis | null;
  readonly admin: DbAccess;
  readonly root: Kysely<unknown>;
  readonly spaces: SchedulingSpaces;
  readonly state: SeedState;
  readonly ports: SchedulingPorts;
  provision(tenantId?: string): Promise<string>;
  stop(): Promise<void>;
}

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

export const ownerHeaders = (
  tenantId: string,
  opts: { roles?: string[]; branchScope?: string[]; accountId?: string } = {},
) => ({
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

export async function startSchedulingEnv(opts: { readonly withRedis?: boolean | undefined } = {}): Promise<SchedulingEnv> {
  const mysql = await startMysql();
  const redisContainer = opts.withRedis === false ? null : await startRedis();
  const redis = redisContainer ? new Redis({ host: redisContainer.getHost(), port: redisContainer.getMappedPort(6379), maxRetriesPerRequest: 2 }) : null;

  const admin: DbAccess = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = db(admin);
  await ensureDomainUser(root, 'scheduling', 'svc_scheduling', 'pw');

  const all = await loadDomainMigrations(SERVICES, 'scheduling');
  const tenantMs = tenantMigrationsOf(all);
  const globalMs = globalMigrationsOf(all).filter((m) => m.space === 'koovela_projections');
  const platformMs = globalMigrationsOf(all).filter((m) => m.space === 'koovela_platform');

  await ensureSchema(root, 'koovela_platform');
  await applyPending(admin, 'koovela_platform', platformMs);
  await applyTableGrants(root, 'koovela_platform', { domains: ['scheduling'] });
  await ensureSchema(root, 'koovela_projections');
  await applyPending(admin, 'koovela_projections', globalMs);
  await applyTableGrants(root, 'koovela_projections', { domains: ['scheduling'] });

  process.env.MYSQL_USER_SCHEDULING = 'svc_scheduling';
  process.env.MYSQL_PASSWORD_SCHEDULING = 'pw';

  const resolver = createTenancyDb<unknown>({ domain: 'scheduling', host: admin.host, port: admin.port, poolSize: 25 });
  const spaces = spacesFrom(resolver);

  const state: SeedState = {
    tenantState: 'active',
    businesses: [],
    businessesByTenant: new Map(),
    branchHours: new Map(),
    services: new Map(),
    combos: new Map(),
    invisiblePublicItems: new Set(),
    eligibleByBranchItem: new Map(),
    workIntervalsByProBranch: new Map(),
    timeOffByPro: new Map(),
    phoneToConsumerId: new Map(),
    preRegisteredConsumers: new Map(),
  };

  const ports: SchedulingPorts = {
    tenancy: {
      getTenantState: async () => state.tenantState,
      getBusinessesSummary: async ({ tenantId }) =>
        state.businessesByTenant.size > 0 ? (state.businessesByTenant.get(tenantId) ?? []) : state.businesses,
      getBranchHours: async ({ branchId }) => state.branchHours.get(branchId) ?? null,
    },
    catalog: {
      getServiceVersionAt: async ({ serviceId }) => state.services.get(serviceId) ?? null,
      getComboPlan: async ({ comboId }) => state.combos.get(comboId) ?? null,
      isItemPubliclyVisible: async ({ itemId }) => !state.invisiblePublicItems.has(itemId),
    },
    workforce: {
      listEligibleProfessionals: async ({ branchId, itemKind, itemId }) =>
        state.eligibleByBranchItem.get(`${branchId}:${itemKind}:${itemId}`) ?? [],
      getWorkIntervals: async ({ professionalId, branchId, from, to }) => {
        const entry = state.workIntervalsByProBranch.get(`${professionalId}:${branchId}`);
        if (!entry) return { version: 'empty', intervals: [] };
        const fromMs = from.getTime();
        const toMs = to.getTime();
        const sliced = entry.intervals
          .map((iv) => ({
            start: Math.max(fromMs, Date.parse(iv.start)),
            end: Math.min(toMs, Date.parse(iv.end)),
          }))
          .filter((iv) => iv.end > iv.start)
          .map((iv) => ({ start: new Date(iv.start).toISOString(), end: new Date(iv.end).toISOString() }));
        return { version: entry.version, intervals: sliced };
      },
      checkTimeOff: async ({ professionalId, from, to }) => {
        const fromMs = from.getTime();
        const toMs = to.getTime();
        const list = (state.timeOffByPro.get(professionalId) ?? []).filter(
          (t) => Date.parse(t.ends_at) > fromMs && Date.parse(t.starts_at) < toMs,
        );
        return { has_conflict: list.length > 0, items: list };
      },
      getProfessional: async ({ professionalId }) => ({
        professional_id: professionalId,
        person_id: null,
        state: 'active',
        branch_ids: state.businesses.flatMap((b) => b.branches.map((br) => br.branch_id)),
      }),
    },
    subjectDuration: {
      async resolveDuration({ baseDurationMin }) {
        return { durationMin: baseDurationMin, durationRuleVersionId: null };
      },
    },
    identity: {
      async preRegisterConsumer({ name, phone }) {
        const clean = phone.replace(/\D+/g, '');
        const existing = state.phoneToConsumerId.get(clean);
        if (existing) return { consumer_id: existing };
        const id = newId();
        state.phoneToConsumerId.set(clean, id);
        state.preRegisteredConsumers.set(id, { name, phone: clean });
        return { consumer_id: id };
      },
      async lookupConsumerByPhone({ phone }) {
        const clean = phone.replace(/\D+/g, '');
        const id = state.phoneToConsumerId.get(clean);
        return id ? { consumer_id: id } : null;
      },
    },
  };

  return {
    mysql,
    redisContainer,
    redis,
    admin,
    root,
    spaces,
    state,
    ports,
    async provision(tenantId = newId()) {
      const schema = schemaNameFor(tenantId);
      await ensureSchema(root, schema);
      await applyPending(admin, schema, tenantMs);
      await applyTableGrants(root, schema, {
        domains: ['scheduling'],
        appendOnly: new Set(tenantMs.flatMap((m) => m.appendOnly)),
      });
      return tenantId;
    },
    async stop() {
      await spaces.destroy().catch(() => undefined);
      await root.destroy().catch(() => undefined);
      await redis?.quit().catch(() => undefined);
      await redisContainer?.stop().catch(() => undefined);
      await mysql?.stop().catch(() => undefined);
    },
  };
}

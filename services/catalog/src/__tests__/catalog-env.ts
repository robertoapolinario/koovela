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
import { createTenancyDb } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { upsertBranchRef, upsertBusinessRef } from '../business-ref.ts';
import type { Caller } from '../context.ts';
import { spacesFrom, type CatalogSpaces } from '../tenant-db.ts';

const SERVICES = fileURLToPath(new URL('../../../', import.meta.url));

/** PNG 1x1 válido sem depender de pacotes extras de imagem no domínio. */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export interface CatalogEnv {
  readonly mysql: StartedMySqlContainer;
  readonly admin: DbAccess;
  readonly root: Kysely<unknown>;
  readonly spaces: CatalogSpaces;
  readonly store: ObjectStore & { readonly keys: string[] };
  provision(tenantId?: string): Promise<string>;
  seedBusiness(
    tenantId: string,
    opts?: {
      readonly businessId?: string;
      readonly slug?: string;
      readonly vertical_code?: string;
      readonly price_display?: 'public' | 'never';
      readonly state?: 'draft' | 'published' | 'unpublished';
      readonly branches?: readonly { readonly branch_id?: string; readonly name: string; readonly slug?: string | null; readonly state?: 'draft' | 'active' | 'paused' | 'closed' }[];
    },
  ): Promise<{ readonly businessId: string; readonly branchIds: readonly string[]; readonly slug: string }>;
  stop(): Promise<void>;
}

export async function startCatalogEnv(): Promise<CatalogEnv> {
  const mysql = await startMysql();
  const admin: DbAccess = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = db(admin);
  await ensureDomainUser(root, 'catalog', 'svc_catalog', 'pc');

  const all = await loadDomainMigrations(SERVICES, 'catalog');
  const globalMs = all.filter((m) => m.space === 'koovela_platform');
  const tenantMs = tenantMigrationsOf(all);

  await ensureSchema(root, 'koovela_platform');
  await applyPending(admin, 'koovela_platform', globalMs);
  await applyTableGrants(root, 'koovela_platform', {
    domains: ['catalog', 'platform'],
    appendOnly: new Set(globalMs.flatMap((m) => m.appendOnly)),
  });

  process.env.MYSQL_USER_CATALOG = 'svc_catalog';
  process.env.MYSQL_PASSWORD_CATALOG = 'pc';
  const resolver = createTenancyDb<unknown>({ domain: 'catalog', host: admin.host, port: admin.port, poolSize: 20 });
  const spaces = spacesFrom(resolver);

  const keys: string[] = [];
  const store: CatalogEnv['store'] = {
    keys,
    async put(key) {
      keys.push(key);
    },
  };

  return {
    mysql,
    admin,
    root,
    spaces,
    store,
    async provision(tenantId = newId()) {
      const schema = `t_${tenantId.replaceAll('-', '')}`;
      await ensureSchema(root, schema);
      await applyPending(admin, schema, tenantMs);
      await applyTableGrants(root, schema, {
        domains: ['catalog', 'platform'],
        appendOnly: new Set(tenantMs.flatMap((m) => m.appendOnly)),
      });
      return tenantId;
    },
    async seedBusiness(tenantId, opts = {}) {
      const businessId = opts.businessId ?? newId();
      const slug = opts.slug ?? `negocio-${businessId.slice(-8)}`;
      const tdb = spaces.tenant(tenantId);
      await upsertBusinessRef(tdb, {
        business_id: businessId,
        slug,
        vertical_code: opts.vertical_code ?? 'nails',
        price_display: opts.price_display ?? 'public',
        state: opts.state ?? 'published',
      });
      const branchInputs = opts.branches ?? [{ name: 'Centro', state: 'active' }];
      const branchIds: string[] = [];
      for (const br of branchInputs) {
        const bid = br.branch_id ?? newId();
        branchIds.push(bid);
        await upsertBranchRef(tdb, {
          branch_id: bid,
          business_id: businessId,
          name: br.name,
          slug: br.slug ?? null,
          state: br.state ?? 'active',
        });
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

export const ownerOf = (tenantId: string, extra: Partial<Caller> = {}): Caller => ({
  accountId: newId(),
  tenantId,
  roles: ['owner'],
  branchScope: null,
  ip: '203.0.113.10',
  device: 'Teste/1.0',
  requestId: newId(),
  correlationId: newId(),
  ...extra,
});

export const managerOf = (tenantId: string, branchId: string, extra: Partial<Caller> = {}): Caller => ({
  accountId: newId(),
  tenantId,
  roles: ['manager'],
  branchScope: [branchId],
  ip: '203.0.113.11',
  device: 'Teste/1.0',
  requestId: newId(),
  correlationId: newId(),
  ...extra,
});

export const adminOf = (role: 'sre' | 'growth' = 'sre'): Caller => ({
  accountId: newId(),
  tenantId: '',
  roles: [role],
  branchScope: null,
  ip: '203.0.113.12',
  device: 'Backoffice/1.0',
  requestId: newId(),
  correlationId: newId(),
});

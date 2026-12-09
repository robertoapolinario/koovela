import type { Kysely, Transaction } from 'kysely';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { CatalogTenantDb } from './db.ts';
import { sharedSpaces, type CatalogSpaces } from './tenant-db.ts';

export interface BusinessRef {
  readonly business_id: string;
  readonly slug: string;
  readonly vertical_code: string;
  readonly price_display: 'public' | 'never';
  readonly state: 'draft' | 'published' | 'unpublished';
}

export interface BranchRef {
  readonly branch_id: string;
  readonly business_id: string;
  readonly name: string;
  readonly slug: string | null;
  readonly state: 'draft' | 'active' | 'paused' | 'closed';
}

export interface TenancyFallback {
  getBusiness(tenantId: string, businessId: string): Promise<{ business: BusinessRef; branches: BranchRef[] } | null>;
  getBusinessBySlug(tenantId: string, slug: string): Promise<{ business: BusinessRef; branches: BranchRef[] } | null>;
}

export const tenancySyncTopology: Topology = {
  exchange: 'tenancy.events',
  queue: 'catalog.tenancy-sync',
  bindings: [
    'tenancy.business.published.v1',
    'tenancy.business.unpublished.v1',
    'tenancy.business.updated.v1',
    'tenancy.slug.changed.v1',
    'tenancy.branch.created.v1',
    'tenancy.branch.updated.v1',
    'tenancy.branch.state_changed.v1',
  ],
  dlq: 'catalog.tenancy-sync.dlq',
};

export async function upsertBusinessRef(trx: Transaction<CatalogTenantDb> | Kysely<CatalogTenantDb>, b: BusinessRef): Promise<void> {
  await trx
    .insertInto('catalog_business_ref')
    .values({
      business_id: uuidToBin(b.business_id),
      slug: b.slug,
      vertical_code: b.vertical_code,
      price_display: b.price_display,
      state: b.state,
    })
    .onDuplicateKeyUpdate({
      slug: b.slug,
      vertical_code: b.vertical_code,
      price_display: b.price_display,
      state: b.state,
      updated_at: new Date(),
    })
    .execute();
}

export async function upsertBranchRef(trx: Transaction<CatalogTenantDb> | Kysely<CatalogTenantDb>, br: BranchRef): Promise<void> {
  await trx
    .insertInto('catalog_branch_ref')
    .values({
      branch_id: uuidToBin(br.branch_id),
      business_id: uuidToBin(br.business_id),
      name: br.name,
      slug: br.slug,
      state: br.state,
    })
    .onDuplicateKeyUpdate({
      name: br.name,
      slug: br.slug,
      state: br.state,
      updated_at: new Date(),
    })
    .execute();
}

export function tenancySyncConsumer(spaces: () => CatalogSpaces = sharedSpaces) {
  return {
    topology: tenancySyncTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      const tenantDb = spaces().tenant(env.tenant_id);
      const d = env.data as Record<string, unknown>;
      return tenantDb.transaction().execute(async (trx) => {
        const dup = await trx
          .insertInto('catalog_inbox')
          .ignore()
          .values({ consumer: tenancySyncTopology.queue, event_id: env.event_id })
          .executeTakeFirst();
        if (Number(dup.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';

        if (env.event_type.startsWith('tenancy.business.')) {
          const businessId = String(d.business_id);
          await upsertBusinessRef(trx, {
            business_id: businessId,
            slug: String(d.slug),
            vertical_code: String(d.vertical_code),
            price_display: d.price_display === 'never' ? 'never' : 'public',
            state: (d.state as BusinessRef['state']) ?? 'draft',
          });
          return 'business_synced';
        }
        if (env.event_type === 'tenancy.slug.changed.v1') {
          await trx
            .updateTable('catalog_business_ref')
            .set({ slug: String(d.new_slug), updated_at: new Date() })
            .where('business_id', '=', uuidToBin(String(d.business_id)))
            .execute();
          return 'slug_synced';
        }
        if (env.event_type.startsWith('tenancy.branch.')) {
          const branchId = String(d.branch_id);
          const businessId = String(d.business_id);
          const existing = await trx.selectFrom('catalog_branch_ref').selectAll().where('branch_id', '=', uuidToBin(branchId)).executeTakeFirst();
          await upsertBranchRef(trx, {
            branch_id: branchId,
            business_id: businessId,
            name: typeof d.name === 'string' ? d.name : (existing?.name ?? 'Unidade'),
            slug: typeof d.slug === 'string' || d.slug === null ? (d.slug as string | null) : (existing?.slug ?? null),
            state: (d.state as BranchRef['state']) ?? existing?.state ?? 'active',
          });
          return 'branch_synced';
        }
        return 'ignored';
      });
    },
  };
}

export async function requireBusinessRef(
  tenantDb: Kysely<CatalogTenantDb>,
  tenantId: string,
  businessId?: string,
  fallback?: TenancyFallback,
): Promise<BusinessRef> {
  const row = businessId
    ? await tenantDb.selectFrom('catalog_business_ref').selectAll().where('business_id', '=', uuidToBin(businessId)).executeTakeFirst()
    : await tenantDb.selectFrom('catalog_business_ref').selectAll().orderBy('updated_at', 'desc').executeTakeFirst();
  if (row) {
    return {
      business_id: binToUuid(row.business_id),
      slug: row.slug,
      vertical_code: row.vertical_code,
      price_display: row.price_display,
      state: row.state,
    };
  }
  if (fallback && businessId) {
    const resolved = await fallback.getBusiness(tenantId, businessId);
    if (resolved) {
      await upsertBusinessRef(tenantDb, resolved.business);
      for (const br of resolved.branches) await upsertBranchRef(tenantDb, br);
      return resolved.business;
    }
  }
  throw new AppError('platform.not_found', 404);
}

export async function resolveBusinessBySlug(
  tenantDb: Kysely<CatalogTenantDb>,
  tenantId: string,
  slug: string,
  fallback?: TenancyFallback,
): Promise<BusinessRef | null> {
  const row = await tenantDb.selectFrom('catalog_business_ref').selectAll().where('slug', '=', slug).executeTakeFirst();
  if (row && (row.state === 'published' || !fallback)) {
    return {
      business_id: binToUuid(row.business_id),
      slug: row.slug,
      vertical_code: row.vertical_code,
      price_display: row.price_display,
      state: row.state,
    };
  }
  if (fallback) {
    const resolved = await fallback.getBusinessBySlug(tenantId, slug);
    if (resolved) {
      await upsertBusinessRef(tenantDb, resolved.business);
      for (const br of resolved.branches) await upsertBranchRef(tenantDb, br);
      return resolved.business;
    }
  }
  if (row) {
    return {
      business_id: binToUuid(row.business_id),
      slug: row.slug,
      vertical_code: row.vertical_code,
      price_display: row.price_display,
      state: row.state,
    };
  }
  return null;
}

export function httpTenancyFallback(opts: {
  readonly baseUrl: string;
  readonly token: () => string | undefined;
  readonly fetchFn?: typeof fetch | undefined;
}): TenancyFallback {
  const doFetch = opts.fetchFn ?? fetch;
  const loadSummary = async (tenantId: string) => {
    const tok = opts.token();
    if (!tok) return [];
    try {
      const res = await doFetch(`${opts.baseUrl}/v1/internal/tenancy/businesses/summary`, {
        headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': tenantId },
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return [];
      const body = (await res.json()) as {
        items?: {
          business_id: string;
          slug?: string | undefined;
          vertical_code: string;
          price_display: 'public' | 'never';
          state?: BusinessRef['state'] | undefined;
          branches: { branch_id: string; name: string; slug?: string | null | undefined; state?: BranchRef['state'] | undefined }[];
        }[];
      };
      return body.items ?? [];
    } catch {
      return [];
    }
  };
  const mapItem = (
    item: NonNullable<Awaited<ReturnType<typeof loadSummary>>[number]>,
  ): { business: BusinessRef; branches: BranchRef[] } | null => {
    if (!item.slug) return null;
    return {
      business: {
        business_id: item.business_id,
        slug: item.slug,
        vertical_code: item.vertical_code,
        price_display: item.price_display === 'never' ? 'never' : 'public',
        state: item.state ?? 'draft',
      },
      branches: item.branches.map((br) => ({
        branch_id: br.branch_id,
        business_id: item.business_id,
        name: br.name,
        slug: br.slug ?? null,
        state: br.state ?? 'active',
      })),
    };
  };
  return {
    async getBusiness(tenantId, businessId) {
      const items = await loadSummary(tenantId);
      const found = items.find((i) => i.business_id === businessId);
      return found ? mapItem(found) : null;
    },
    async getBusinessBySlug(tenantId, slug) {
      const items = await loadSummary(tenantId);
      const found = items.find((i) => i.slug === slug);
      return found ? mapItem(found) : null;
    },
  };
}

export async function listBusinessBranches(
  tenantDb: Kysely<CatalogTenantDb>,
  businessId: string,
): Promise<BranchRef[]> {
  const rows = await tenantDb
    .selectFrom('catalog_branch_ref')
    .selectAll()
    .where('business_id', '=', uuidToBin(businessId))
    .orderBy('name')
    .execute();
  return rows.map((r) => ({
    branch_id: binToUuid(r.branch_id),
    business_id: binToUuid(r.business_id),
    name: r.name,
    slug: r.slug,
    state: r.state,
  }));
}

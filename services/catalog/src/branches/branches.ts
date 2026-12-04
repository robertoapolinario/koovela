import type { Kysely, Selectable } from 'kysely';
import type { Money } from '@koovela/platform-money';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { requireBusinessRef, type TenancyFallback } from '../business-ref.ts';
import { auditAction, forbidden, isManager, isOwner, notFound, publishEvent, reachesBranch, type Caller } from '../context.ts';
import type { CatalogTenantDb } from '../db.ts';
import { centsOf, moneyFromCents, moneyToJson } from '../services/money.ts';
import { publicCatalogUrls, type Purger } from '../services/services.ts';
import { planVersionInsert, resolveVersionAt, type VersionRecord } from '../versions/versions.ts';

export interface BranchDeps {
  readonly tenant: Kysely<CatalogTenantDb>;
  readonly purge?: Purger | undefined;
  readonly fallback?: TenancyFallback | undefined;
  readonly now?: (() => Date) | undefined;
}

export async function effectiveServicePriceAt(
  tenant: Kysely<CatalogTenantDb>,
  serviceId: string,
  branchId: string,
  at: Date,
): Promise<{
  readonly serviceVersionRow: Selectable<CatalogTenantDb['catalog_service_version']>;
  readonly branchPriceVersionId: string | null;
  readonly price: Money;
  readonly available: boolean;
}> {
  const svc = await tenant
    .selectFrom('catalog_service')
    .selectAll()
    .where('service_id', '=', uuidToBin(serviceId))
    .executeTakeFirst();
  if (!svc) throw notFound();

  const availRow = await tenant
    .selectFrom('catalog_service_branch')
    .select('available')
    .where('service_id', '=', svc.service_id)
    .where('branch_id', '=', uuidToBin(branchId))
    .executeTakeFirst();
  const available = availRow ? Boolean(availRow.available) : Boolean(svc.all_branches);

  const svcVersions = await tenant
    .selectFrom('catalog_service_version')
    .selectAll()
    .where('service_id', '=', svc.service_id)
    .execute();
  const svcVer = resolveVersionAt(
    svcVersions.map((r) => ({ id: binToUuid(r.service_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
    at,
  )?.row;
  if (!svcVer) throw notFound();

  const branchPrices = await tenant
    .selectFrom('catalog_branch_price_version')
    .selectAll()
    .where('service_id', '=', svc.service_id)
    .where('branch_id', '=', uuidToBin(branchId))
    .execute();
  const brVer = resolveVersionAt(
    branchPrices.map((r) => ({ id: binToUuid(r.version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
    at,
  )?.row;

  const hasOverride = brVer && brVer.amount_cents !== null;
  const price = hasOverride ? moneyFromCents(centsOf(brVer.amount_cents!)) : moneyFromCents(centsOf(svcVer.amount_cents));
  return {
    serviceVersionRow: svcVer,
    branchPriceVersionId: hasOverride ? binToUuid(brVer.version_id) : null,
    price,
    available,
  };
}

export async function setBranchAvailability(
  deps: BranchDeps,
  c: Caller,
  serviceId: string,
  branchId: string,
  input: { readonly available?: boolean | undefined; readonly price?: Money | null | undefined; readonly valid_from?: Date | undefined },
) {
  if (!isOwner(c) && !isManager(c)) throw forbidden();
  if (!reachesBranch(c, branchId)) throw notFound();

  const svc = await deps.tenant
    .selectFrom('catalog_service')
    .selectAll()
    .where('service_id', '=', uuidToBin(serviceId))
    .executeTakeFirst();
  if (!svc) throw notFound();

  const b = await requireBusinessRef(deps.tenant, c.tenantId, binToUuid(svc.business_id), deps.fallback);
  const now = deps.now?.() ?? new Date();
  let newAvailable: boolean;
  let newBranchPriceVersionId: string | null = null;

  await deps.tenant.transaction().execute(async (trx) => {
    const existingAvail = await trx
      .selectFrom('catalog_service_branch')
      .select('available')
      .where('service_id', '=', svc.service_id)
      .where('branch_id', '=', uuidToBin(branchId))
      .executeTakeFirst();
    newAvailable = input.available ?? (existingAvail ? Boolean(existingAvail.available) : Boolean(svc.all_branches));

    await trx
      .insertInto('catalog_service_branch')
      .values({ service_id: svc.service_id, branch_id: uuidToBin(branchId), available: newAvailable, updated_at: now })
      .onDuplicateKeyUpdate({ available: newAvailable, updated_at: now })
      .execute();

    if (input.price !== undefined) {
      const validFrom = input.valid_from ?? now;
      const existingPrices = await trx
        .selectFrom('catalog_branch_price_version')
        .selectAll()
        .where('service_id', '=', svc.service_id)
        .where('branch_id', '=', uuidToBin(branchId))
        .execute();
      const mapped: VersionRecord[] = existingPrices.map((r) => ({
        id: binToUuid(r.version_id),
        number: Number(r.number),
        valid_from: new Date(r.valid_from),
        status: r.status,
        created_at: new Date(r.created_at),
      }));
      const plan = planVersionInsert(mapped, { validFrom, now });
      for (const sid of plan.supersededIds) {
        await trx.updateTable('catalog_branch_price_version').set({ status: 'superseded' }).where('version_id', '=', uuidToBin(sid)).execute();
      }
      for (const rid of plan.replacedIds) {
        await trx.updateTable('catalog_branch_price_version').set({ status: 'replaced' }).where('version_id', '=', uuidToBin(rid)).execute();
      }
      const vid = newId();
      await trx
        .insertInto('catalog_branch_price_version')
        .values({
          version_id: uuidToBin(vid),
          service_id: svc.service_id,
          branch_id: uuidToBin(branchId),
          number: plan.nextNumber,
          amount_cents: input.price === null ? null : input.price.cents.toString(),
          currency: input.price === null ? null : input.price.currency,
          valid_from: validFrom,
          status: plan.newStatus,
          author_id: uuidToBin(c.accountId),
          created_at: now,
        })
        .execute();
      if (input.price !== null && plan.newStatus === 'current') {
        newBranchPriceVersionId = vid;
      }
    }

    await publishEvent(
      trx,
      'catalog.branch_availability.changed.v1',
      {
        service_id: serviceId,
        branch_id: branchId,
        business_id: b.business_id,
        available: newAvailable,
        branch_price_version_id: newBranchPriceVersionId,
        valid_from: (input.valid_from ?? now).toISOString(),
      },
      c,
    );

    await auditAction(trx, c, {
      action: 'catalog.branch_price.update',
      target: { type: 'catalog_service_branch', id: serviceId },
      details: {
        business_id: b.business_id,
        branch_id: branchId,
        available: newAvailable,
        ...(input.price !== undefined ? { amount_cents: input.price ? input.price.cents.toString() : null } : {}),
      },
    });
  });

  await deps.purge?.(publicCatalogUrls(b.slug));
  const resolved = await effectiveServicePriceAt(deps.tenant, serviceId, branchId, now);
  return {
    service_id: serviceId,
    branch_id: branchId,
    available: resolved.available,
    branch_price: resolved.branchPriceVersionId ? moneyToJson(resolved.price) : null,
    effective_price: moneyToJson(resolved.price),
    branch_price_version_id: resolved.branchPriceVersionId,
  };
}

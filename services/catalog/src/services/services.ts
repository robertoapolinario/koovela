import type { Kysely, Selectable } from 'kysely';
import { uploadImage, type ObjectStore } from '@koovela/platform-media';
import type { Money } from '@koovela/platform-money';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { AppError } from '@koovela/platform-errors';
import { listBusinessBranches, requireBusinessRef, type TenancyFallback } from '../business-ref.ts';
import { auditAction, forbidden, isManager, isOwner, notFound, publishEvent, reachesBranch, type Caller } from '../context.ts';
import type { CatalogTenantDb, ItemState, PriceKind, Visibility } from '../db.ts';
import { centsOf, moneyFromCents, moneyToJson } from './money.ts';
import { planVersionInsert, type VersionRecord } from '../versions/versions.ts';

export type Purger = (urls: readonly string[]) => Promise<unknown>;
export const publicCatalogUrls = (slug: string): string[] => [`https://koovela.com/${slug}`, `https://api.koovela.com/v1/public/${slug}/catalog`];

export interface ServiceDeps {
  readonly tenant: Kysely<CatalogTenantDb>;
  readonly store?: ObjectStore | undefined;
  readonly cdnBaseUrl?: string | undefined;
  readonly maxBytes?: number | undefined;
  readonly purge?: Purger | undefined;
  readonly fallback?: TenancyFallback | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface CreateServiceInput {
  readonly business_id?: string | undefined;
  readonly name: string;
  readonly description?: string | undefined;
  readonly group_id?: string | null | undefined;
  readonly position?: number | undefined;
  readonly visibility?: Visibility | undefined;
  readonly duration_min: number;
  readonly prep_min?: number | undefined;
  readonly cleanup_min?: number | undefined;
  readonly price_kind: PriceKind;
  readonly price: Money;
  readonly all_branches?: boolean | undefined;
  readonly branch_ids?: readonly string[] | undefined;
}

export interface UpdateServiceInput {
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly group_id?: string | null | undefined;
  readonly position?: number | undefined;
  readonly visibility?: Visibility | undefined;
  readonly state?: ItemState | undefined;
  readonly duration_min?: number | undefined;
  readonly prep_min?: number | undefined;
  readonly cleanup_min?: number | undefined;
  readonly price_kind?: PriceKind | undefined;
  readonly price?: Money | undefined;
  readonly all_branches?: boolean | undefined;
  readonly branch_ids?: readonly string[] | undefined;
  readonly valid_from?: Date | undefined;
}

function assertDurationAndBuffers(durationMin: number, prepMin: number, cleanupMin: number): void {
  if (!Number.isInteger(durationMin) || durationMin < 5 || durationMin > 720 || durationMin % 5 !== 0) {
    throw new AppError('catalog.invalid_duration', 422);
  }
  if (!Number.isInteger(prepMin) || prepMin < 0 || prepMin > 120 || prepMin % 5 !== 0) {
    throw new AppError('catalog.invalid_buffer', 422);
  }
  if (!Number.isInteger(cleanupMin) || cleanupMin < 0 || cleanupMin > 120 || cleanupMin % 5 !== 0) {
    throw new AppError('catalog.invalid_buffer', 422);
  }
}

// ---------- Grupos de serviços ----------

export async function listServiceGroups(
  deps: ServiceDeps,
  c: Caller,
  opts: { readonly businessId?: string | undefined; readonly cursor?: string | undefined; readonly limit?: number | undefined } = {},
) {
  const b = await requireBusinessRef(deps.tenant, c.tenantId, opts.businessId, deps.fallback);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  const rows = await deps.tenant
    .selectFrom('catalog_service_group')
    .selectAll()
    .where('business_id', '=', uuidToBin(b.business_id))
    .orderBy('position')
    .orderBy('group_id')
    .execute();
  const mapped = rows.map((r) => ({
    group_id: binToUuid(r.group_id),
    business_id: binToUuid(r.business_id),
    name: r.name,
    position: Number(r.position),
  }));
  const start = opts.cursor ? Math.max(0, mapped.findIndex((x) => x.group_id === opts.cursor) + 1) : 0;
  const page = mapped.slice(start, start + limit);
  const next_cursor = start + limit < mapped.length ? page.at(-1)?.group_id ?? null : null;
  return { items: page, next_cursor };
}

export async function createServiceGroup(
  deps: ServiceDeps,
  c: Caller,
  input: { readonly business_id?: string | undefined; readonly name: string; readonly position?: number | undefined },
) {
  if (!isOwner(c)) throw forbidden();
  const b = await requireBusinessRef(deps.tenant, c.tenantId, input.business_id, deps.fallback);
  const groupId = newId();
  const pos = input.position ?? 0;
  const now = deps.now?.() ?? new Date();
  await deps.tenant
    .insertInto('catalog_service_group')
    .values({
      group_id: uuidToBin(groupId),
      business_id: uuidToBin(b.business_id),
      name: input.name.trim(),
      position: pos,
      created_at: now,
      updated_at: now,
    })
    .execute();
  await deps.purge?.(publicCatalogUrls(b.slug));
  return { group_id: groupId, business_id: b.business_id, name: input.name.trim(), position: pos };
}

export async function updateServiceGroup(
  deps: ServiceDeps,
  c: Caller,
  groupId: string,
  patch: { readonly name?: string | undefined; readonly position?: number | undefined },
) {
  if (!isOwner(c)) throw forbidden();
  const row = await deps.tenant
    .selectFrom('catalog_service_group')
    .selectAll()
    .where('group_id', '=', uuidToBin(groupId))
    .executeTakeFirst();
  if (!row) throw notFound();
  const name = patch.name !== undefined ? patch.name.trim() : row.name;
  const position = patch.position !== undefined ? patch.position : Number(row.position);
  await deps.tenant
    .updateTable('catalog_service_group')
    .set({ name, position, updated_at: deps.now?.() ?? new Date() })
    .where('group_id', '=', row.group_id)
    .execute();
  const b = await requireBusinessRef(deps.tenant, c.tenantId, binToUuid(row.business_id), deps.fallback);
  await deps.purge?.(publicCatalogUrls(b.slug));
  return { group_id: groupId, business_id: b.business_id, name, position };
}

export async function deleteServiceGroup(deps: ServiceDeps, c: Caller, groupId: string): Promise<void> {
  if (!isOwner(c)) throw forbidden();
  const row = await deps.tenant
    .selectFrom('catalog_service_group')
    .selectAll()
    .where('group_id', '=', uuidToBin(groupId))
    .executeTakeFirst();
  if (!row) throw notFound();
  const inUse = await deps.tenant
    .selectFrom('catalog_service')
    .select('service_id')
    .where('group_id', '=', row.group_id)
    .executeTakeFirst();
  if (inUse) throw new AppError('catalog.group_in_use', 409);
  await deps.tenant.deleteFrom('catalog_service_group').where('group_id', '=', row.group_id).execute();
}

// ---------- Serviços ----------

function parseJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === 'string') return JSON.parse(raw) as T[];
  return [];
}

async function serviceBranchViews(
  tenant: Kysely<CatalogTenantDb>,
  serviceIdBin: Buffer,
  businessId: string,
  allBranches: boolean,
  defaultPrice: Money,
  at: Date,
) {
  const branches = await listBusinessBranches(tenant, businessId);
  const availRows = await tenant.selectFrom('catalog_service_branch').selectAll().where('service_id', '=', serviceIdBin).execute();
  const availMap = new Map(availRows.map((r) => [binToUuid(r.branch_id), Boolean(r.available)]));
  const priceRows = await tenant.selectFrom('catalog_branch_price_version').selectAll().where('service_id', '=', serviceIdBin).execute();

  return branches.map((br) => {
    const available = availMap.has(br.branch_id) ? availMap.get(br.branch_id)! : allBranches;
    const forBranch = priceRows
      .filter((p) => binToUuid(p.branch_id) === br.branch_id && p.status !== 'replaced' && new Date(p.valid_from).getTime() <= at.getTime())
      .sort((a, b) => new Date(b.valid_from).getTime() - new Date(a.valid_from).getTime() || b.number - a.number);
    const activePriceRow = forBranch[0];
    const hasOverride = activePriceRow && activePriceRow.amount_cents !== null;
    const branchPrice = hasOverride ? moneyFromCents(centsOf(activePriceRow.amount_cents!)) : null;
    return {
      service_id: binToUuid(serviceIdBin),
      branch_id: br.branch_id,
      available,
      branch_price: branchPrice ? moneyToJson(branchPrice) : null,
      effective_price: moneyToJson(branchPrice ?? defaultPrice),
      branch_price_version_id: hasOverride ? binToUuid(activePriceRow.version_id) : null,
    };
  });
}

async function toServiceView(deps: ServiceDeps, row: Selectable<CatalogTenantDb['catalog_service']>, warnings: string[] = []) {
  const at = deps.now?.() ?? new Date();
  const versions = await deps.tenant
    .selectFrom('catalog_service_version')
    .selectAll()
    .where('service_id', '=', row.service_id)
    .orderBy('number', 'asc')
    .execute();
  const active =
    versions
      .filter((v) => v.status !== 'replaced' && new Date(v.valid_from).getTime() <= at.getTime())
      .sort((a, b) => new Date(b.valid_from).getTime() - new Date(a.valid_from).getTime() || b.number - a.number)[0] ??
    versions.at(-1);
  if (!active) throw notFound();
  const price = moneyFromCents(centsOf(active.amount_cents));
  const ids = parseJsonArray<string>(row.photo_media_ids);
  const urlsMap = parseJsonArray<{ media_id: string; urls: Record<string, unknown> }>(row.photo_media_urls);
  const photos = ids.map((id) => ({
    media_id: id,
    urls: urlsMap.find((x) => x.media_id === id)?.urls ?? {},
  }));
  const allBranches = Boolean(row.all_branches);
  const branches = await serviceBranchViews(deps.tenant, row.service_id, binToUuid(row.business_id), allBranches, price, at);

  return {
    service_id: binToUuid(row.service_id),
    business_id: binToUuid(row.business_id),
    group_id: row.group_id ? binToUuid(row.group_id) : null,
    position: Number(row.position),
    name: row.name,
    description: row.description,
    visibility: row.visibility,
    all_branches: allBranches,
    state: row.state,
    used: Boolean(row.used),
    photos,
    service_location_mode: row.service_location_mode,
    quote_mode: row.quote_mode,
    accepted_subject: row.accepted_subject,
    current_version: {
      service_version_id: binToUuid(active.service_version_id),
      service_id: binToUuid(active.service_id),
      number: Number(active.number),
      duration_min: Number(active.duration_min),
      prep_min: Number(active.prep_min),
      cleanup_min: Number(active.cleanup_min),
      price_kind: active.price_kind,
      price: moneyToJson(price),
      valid_from: new Date(active.valid_from).toISOString(),
      status: active.status,
      author_id: binToUuid(active.author_id),
      created_at: new Date(active.created_at).toISOString(),
    },
    branches,
    ...(warnings.length ? { warnings } : {}),
  };
}

async function assertManagerOwnsServiceBranches(tenant: Kysely<CatalogTenantDb>, c: Caller, row: Selectable<CatalogTenantDb['catalog_service']>): Promise<void> {
  if (isOwner(c)) return;
  if (!isManager(c) || Boolean(row.all_branches)) throw notFound();
  const branchRows = await tenant
    .selectFrom('catalog_service_branch')
    .select(['branch_id', 'available'])
    .where('service_id', '=', row.service_id)
    .where('available', '=', true)
    .execute();
  if (branchRows.length === 0 || branchRows.some((b) => !reachesBranch(c, binToUuid(b.branch_id)))) {
    throw notFound();
  }
}

export async function listServices(
  deps: ServiceDeps,
  c: Caller,
  opts: { readonly businessId?: string | undefined; readonly branchId?: string | undefined; readonly state?: ItemState | undefined; readonly cursor?: string | undefined; readonly limit?: number | undefined } = {},
) {
  const b = await requireBusinessRef(deps.tenant, c.tenantId, opts.businessId, deps.fallback);
  if (opts.branchId && !reachesBranch(c, opts.branchId)) throw notFound();
  let q = deps.tenant.selectFrom('catalog_service').selectAll().where('business_id', '=', uuidToBin(b.business_id));
  if (opts.state) q = q.where('state', '=', opts.state);
  const rows = await q.orderBy('position').orderBy('service_id').execute();
  const views = await Promise.all(rows.map((r) => toServiceView(deps, r)));
  const filtered = views.filter((v) => {
    const branchId = opts.branchId;
    if (branchId) {
      const br = v.branches.find((x) => x.branch_id === branchId);
      if (br ? !br.available : !v.all_branches) return false;
    } else if (c.branchScope !== null) {
      const scoped = v.branches.some((x) => reachesBranch(c, x.branch_id) && x.available);
      if (!scoped) return false;
    }
    return true;
  });
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  const start = opts.cursor ? Math.max(0, filtered.findIndex((x) => x.service_id === opts.cursor) + 1) : 0;
  const page = filtered.slice(start, start + limit);
  return { items: page, next_cursor: start + limit < filtered.length ? page.at(-1)?.service_id ?? null : null };
}

export async function createService(deps: ServiceDeps, c: Caller, input: CreateServiceInput) {
  const prepMin = input.prep_min ?? 0;
  const cleanupMin = input.cleanup_min ?? 0;
  assertDurationAndBuffers(input.duration_min, prepMin, cleanupMin);

  const b = await requireBusinessRef(deps.tenant, c.tenantId, input.business_id, deps.fallback);
  const owner = isOwner(c);
  if (!owner && !isManager(c)) throw forbidden();

  let allBranches = input.all_branches ?? true;
  let explicitBranchIds: readonly string[] = input.branch_ids ?? [];
  if (!owner) {
    // REQ-CAT-012: Gerente cria serviço disponível APENAS na(s) sua(s) filial(is).
    if (input.all_branches === true) throw forbidden();
    allBranches = false;
    if (explicitBranchIds.length === 0) {
      explicitBranchIds = c.branchScope ?? [];
    }
    if (explicitBranchIds.length === 0 || explicitBranchIds.some((id) => !reachesBranch(c, id))) {
      throw forbidden();
    }
  }

  if (input.group_id) {
    const g = await deps.tenant
      .selectFrom('catalog_service_group')
      .select('group_id')
      .where('group_id', '=', uuidToBin(input.group_id))
      .where('business_id', '=', uuidToBin(b.business_id))
      .executeTakeFirst();
    if (!g) throw notFound();
  }

  const now = deps.now?.() ?? new Date();
  const serviceId = newId();
  const versionId = newId();
  const name = input.name.trim();
  const visibility: Visibility = input.visibility ?? 'public';

  const duplicate = await deps.tenant
    .selectFrom('catalog_service')
    .select('service_id')
    .where('business_id', '=', uuidToBin(b.business_id))
    .where('name', '=', name)
    .where('state', '!=', 'archived')
    .executeTakeFirst();

  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .insertInto('catalog_service')
      .values({
        service_id: uuidToBin(serviceId),
        business_id: uuidToBin(b.business_id),
        group_id: input.group_id ? uuidToBin(input.group_id) : null,
        position: input.position ?? 0,
        name,
        description: (input.description ?? '').trim(),
        visibility,
        all_branches: allBranches,
        state: 'active',
        photo_media_ids: JSON.stringify([]),
        photo_media_urls: JSON.stringify([]),
        service_location_mode: 'on_premises',
        quote_mode: 'none',
        duration_rule: null,
        accepted_subject: 'self',
        used: false,
        created_at: now,
        updated_at: now,
      })
      .execute();

    await trx
      .insertInto('catalog_service_version')
      .values({
        service_version_id: uuidToBin(versionId),
        service_id: uuidToBin(serviceId),
        number: 1,
        duration_min: input.duration_min,
        prep_min: prepMin,
        cleanup_min: cleanupMin,
        price_kind: input.price_kind,
        amount_cents: input.price.cents.toString(),
        currency: input.price.currency,
        valid_from: now,
        status: 'current',
        author_id: uuidToBin(c.accountId),
        created_at: now,
      })
      .execute();

    if (!allBranches && explicitBranchIds.length > 0) {
      const known = await listBusinessBranches(deps.tenant, b.business_id);
      const targets = new Set(explicitBranchIds);
      for (const br of known) {
        await trx
          .insertInto('catalog_service_branch')
          .values({
            service_id: uuidToBin(serviceId),
            branch_id: uuidToBin(br.branch_id),
            available: targets.has(br.branch_id),
            updated_at: now,
          })
          .onDuplicateKeyUpdate({ available: targets.has(br.branch_id), updated_at: now })
          .execute();
      }
      for (const bid of explicitBranchIds) {
        if (!known.some((k) => k.branch_id === bid)) {
          await trx
            .insertInto('catalog_service_branch')
            .values({ service_id: uuidToBin(serviceId), branch_id: uuidToBin(bid), available: true, updated_at: now })
            .onDuplicateKeyUpdate({ available: true, updated_at: now })
            .execute();
        }
      }
    } else if (explicitBranchIds.length > 0) {
      for (const bid of explicitBranchIds) {
        await trx
          .insertInto('catalog_service_branch')
          .values({ service_id: uuidToBin(serviceId), branch_id: uuidToBin(bid), available: true, updated_at: now })
          .onDuplicateKeyUpdate({ available: true, updated_at: now })
          .execute();
      }
    }

    await publishEvent(
      trx,
      'catalog.service.changed.v1',
      { item_kind: 'service', item_id: serviceId, business_id: b.business_id, version_id: versionId, state: 'active' },
      c,
    );
    if (visibility === 'public') {
      await publishEvent(
        trx,
        'catalog.service.published.v1',
        { item_kind: 'service', item_id: serviceId, business_id: b.business_id, version_id: versionId, state: 'active' },
        c,
      );
    }
    await auditAction(trx, c, {
      action: 'catalog.service.create',
      target: { type: 'catalog_service', id: serviceId },
      details: { business_id: b.business_id, version_id: versionId, price_kind: input.price_kind, amount_cents: input.price.cents.toString() },
    });
  });

  await deps.purge?.(publicCatalogUrls(b.slug));
  const row = await deps.tenant.selectFrom('catalog_service').selectAll().where('service_id', '=', uuidToBin(serviceId)).executeTakeFirstOrThrow();
  return toServiceView(deps, row, duplicate ? ['catalog.duplicate_service_name'] : []);
}

export async function updateService(deps: ServiceDeps, c: Caller, serviceId: string, patch: UpdateServiceInput) {
  const row = await deps.tenant
    .selectFrom('catalog_service')
    .selectAll()
    .where('service_id', '=', uuidToBin(serviceId))
    .executeTakeFirst();
  if (!row) throw notFound();
  await assertManagerOwnsServiceBranches(deps.tenant, c, row);
  const b = await requireBusinessRef(deps.tenant, c.tenantId, binToUuid(row.business_id), deps.fallback);

  const versions = await deps.tenant
    .selectFrom('catalog_service_version')
    .selectAll()
    .where('service_id', '=', row.service_id)
    .orderBy('number', 'asc')
    .execute();
  const now = deps.now?.() ?? new Date();
  const latest = versions.at(-1)!;
  const durationMin = patch.duration_min ?? Number(latest.duration_min);
  const prepMin = patch.prep_min ?? Number(latest.prep_min);
  const cleanupMin = patch.cleanup_min ?? Number(latest.cleanup_min);
  assertDurationAndBuffers(durationMin, prepMin, cleanupMin);

  const priceChanged = patch.price !== undefined && patch.price.cents !== centsOf(latest.amount_cents);
  const priceKindChanged = patch.price_kind !== undefined && patch.price_kind !== latest.price_kind;
  const timingChanged =
    (patch.duration_min !== undefined && patch.duration_min !== Number(latest.duration_min)) ||
    (patch.prep_min !== undefined && patch.prep_min !== Number(latest.prep_min)) ||
    (patch.cleanup_min !== undefined && patch.cleanup_min !== Number(latest.cleanup_min));
  const needsNewVersion = priceChanged || priceKindChanged || timingChanged || patch.valid_from !== undefined;

  const newName = patch.name !== undefined ? patch.name.trim() : row.name;
  const newVis: Visibility = patch.visibility ?? row.visibility;
  const newState: ItemState = patch.state ?? row.state;
  const duplicate =
    patch.name !== undefined && newName !== row.name
      ? await deps.tenant
          .selectFrom('catalog_service')
          .select('service_id')
          .where('business_id', '=', row.business_id)
          .where('name', '=', newName)
          .where('service_id', '!=', row.service_id)
          .where('state', '!=', 'archived')
          .executeTakeFirst()
      : undefined;

  await deps.tenant.transaction().execute(async (trx) => {
    let createdVersionId: string | undefined;
    let validFrom = now;
    if (needsNewVersion) {
      validFrom = patch.valid_from ?? now;
      const mapped: VersionRecord[] = versions.map((v) => ({
        id: binToUuid(v.service_version_id),
        number: Number(v.number),
        valid_from: new Date(v.valid_from),
        status: v.status,
        created_at: new Date(v.created_at),
      }));
      const plan = planVersionInsert(mapped, { validFrom, now });
      for (const sid of plan.supersededIds) {
        await trx.updateTable('catalog_service_version').set({ status: 'superseded' }).where('service_version_id', '=', uuidToBin(sid)).execute();
      }
      for (const rid of plan.replacedIds) {
        await trx.updateTable('catalog_service_version').set({ status: 'replaced' }).where('service_version_id', '=', uuidToBin(rid)).execute();
      }
      createdVersionId = newId();
      const amount = patch.price ?? moneyFromCents(centsOf(latest.amount_cents));
      await trx
        .insertInto('catalog_service_version')
        .values({
          service_version_id: uuidToBin(createdVersionId),
          service_id: row.service_id,
          number: plan.nextNumber,
          duration_min: durationMin,
          prep_min: prepMin,
          cleanup_min: cleanupMin,
          price_kind: patch.price_kind ?? latest.price_kind,
          amount_cents: amount.cents.toString(),
          currency: amount.currency,
          valid_from: validFrom,
          status: plan.newStatus,
          author_id: uuidToBin(c.accountId),
          created_at: now,
        })
        .execute();
    }

    await trx
      .updateTable('catalog_service')
      .set({
        name: newName,
        description: patch.description !== undefined ? patch.description.trim() : row.description,
        group_id: patch.group_id !== undefined ? (patch.group_id ? uuidToBin(patch.group_id) : null) : row.group_id,
        position: patch.position ?? Number(row.position),
        visibility: newVis,
        state: newState,
        all_branches: isOwner(c) && patch.all_branches !== undefined ? patch.all_branches : row.all_branches,
        updated_at: now,
      })
      .where('service_id', '=', row.service_id)
      .execute();

    if (createdVersionId) {
      await publishEvent(
        trx,
        'catalog.service.version_published.v1',
        {
          item_kind: 'service',
          item_id: serviceId,
          business_id: b.business_id,
          version_id: createdVersionId,
          valid_from: validFrom.toISOString(),
          state: newState,
        },
        c,
      );
    }

    if ((newState === 'inactive' || newState === 'archived') && row.state === 'active') {
      await deactivateDependentCombosAndPackages(trx, serviceId, b.business_id, c, now);
      await publishEvent(
        trx,
        'catalog.service.deactivated.v1',
        { item_kind: 'service', item_id: serviceId, business_id: b.business_id, state: newState },
        c,
      );
    } else {
      await publishEvent(
        trx,
        'catalog.service.changed.v1',
        { item_kind: 'service', item_id: serviceId, business_id: b.business_id, state: newState },
        c,
      );
      if (newState === 'active' && newVis === 'public' && (row.state !== 'active' || row.visibility !== 'public')) {
        await publishEvent(
          trx,
          'catalog.service.published.v1',
          { item_kind: 'service', item_id: serviceId, business_id: b.business_id, state: 'active' },
          c,
        );
      }
    }

    await auditAction(trx, c, {
      action: 'catalog.service.update',
      target: { type: 'catalog_service', id: serviceId },
      details: {
        business_id: b.business_id,
        state: newState,
        ...(createdVersionId ? { version_id: createdVersionId, valid_from: validFrom.toISOString() } : {}),
      },
    });
  });

  await deps.purge?.(publicCatalogUrls(b.slug));
  const updated = await deps.tenant.selectFrom('catalog_service').selectAll().where('service_id', '=', row.service_id).executeTakeFirstOrThrow();
  return toServiceView(deps, updated, duplicate ? ['catalog.duplicate_service_name'] : []);
}

export async function deactivateDependentCombosAndPackages(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: any,
  serviceId: string,
  businessId: string,
  c: Caller,
  now: Date,
): Promise<string[]> {
  const affectedCombos = await trx
    .selectFrom('catalog_combo_step')
    .innerJoin('catalog_combo_version', 'catalog_combo_version.combo_version_id', 'catalog_combo_step.combo_version_id')
    .innerJoin('catalog_combo', 'catalog_combo.combo_id', 'catalog_combo_version.combo_id')
    .select(['catalog_combo.combo_id'])
    .distinct()
    .where('catalog_combo_step.service_id', '=', uuidToBin(serviceId))
    .where('catalog_combo.state', '=', 'active')
    .where('catalog_combo_version.status', '=', 'current')
    .execute();

  const deactivatedComboIds: string[] = [];
  for (const row of affectedCombos) {
    const cid = binToUuid(row.combo_id);
    deactivatedComboIds.push(cid);
    await trx.updateTable('catalog_combo').set({ state: 'inactive', updated_at: now }).where('combo_id', '=', row.combo_id).execute();
    await publishEvent(
      trx,
      'catalog.combo.deactivated.v1',
      { item_kind: 'combo', item_id: cid, business_id: businessId, state: 'inactive', reason: 'step_unavailable' },
      c,
    );
  }

  const servicePkgs = await trx
    .selectFrom('catalog_package')
    .select(['package_id'])
    .where('item_kind', '=', 'service')
    .where('item_id', '=', uuidToBin(serviceId))
    .where('state', '=', 'active')
    .execute();
  for (const p of servicePkgs) {
    const pid = binToUuid(p.package_id);
    await trx.updateTable('catalog_package').set({ state: 'inactive', updated_at: now }).where('package_id', '=', p.package_id).execute();
    await publishEvent(
      trx,
      'catalog.package.deactivated.v1',
      { item_kind: 'package', item_id: pid, business_id: businessId, state: 'inactive', reason: 'item_deactivated' },
      c,
    );
  }

  for (const cid of deactivatedComboIds) {
    const comboPkgs = await trx
      .selectFrom('catalog_package')
      .select(['package_id'])
      .where('item_kind', '=', 'combo')
      .where('item_id', '=', uuidToBin(cid))
      .where('state', '=', 'active')
      .execute();
    for (const p of comboPkgs) {
      const pid = binToUuid(p.package_id);
      await trx.updateTable('catalog_package').set({ state: 'inactive', updated_at: now }).where('package_id', '=', p.package_id).execute();
      await publishEvent(
        trx,
        'catalog.package.deactivated.v1',
        { item_kind: 'package', item_id: pid, business_id: businessId, state: 'inactive', reason: 'item_deactivated' },
        c,
      );
    }
  }
  return deactivatedComboIds;
}

export async function deleteService(deps: ServiceDeps, c: Caller, serviceId: string): Promise<void> {
  const row = await deps.tenant.selectFrom('catalog_service').selectAll().where('service_id', '=', uuidToBin(serviceId)).executeTakeFirst();
  if (!row) throw notFound();
  await assertManagerOwnsServiceBranches(deps.tenant, c, row);
  if (row.used) throw new AppError('catalog.service_in_use', 409);

  const inCombo = await deps.tenant.selectFrom('catalog_combo_step').select('service_id').where('service_id', '=', row.service_id).executeTakeFirst();
  const inPackage = await deps.tenant.selectFrom('catalog_package').select('package_id').where('item_kind', '=', 'service').where('item_id', '=', row.service_id).executeTakeFirst();
  if (inCombo || inPackage) throw new AppError('catalog.service_in_use', 409);

  const b = await requireBusinessRef(deps.tenant, c.tenantId, binToUuid(row.business_id), deps.fallback);
  await deps.tenant.transaction().execute(async (trx) => {
    await trx.deleteFrom('catalog_branch_price_version').where('service_id', '=', row.service_id).execute();
    await trx.deleteFrom('catalog_service_branch').where('service_id', '=', row.service_id).execute();
    await trx.deleteFrom('catalog_service_version').where('service_id', '=', row.service_id).execute();
    await trx.deleteFrom('catalog_service').where('service_id', '=', row.service_id).execute();
    await publishEvent(trx, 'catalog.service.changed.v1', { item_kind: 'service', item_id: serviceId, business_id: b.business_id, state: 'deleted' }, c);
    await auditAction(trx, c, { action: 'catalog.service.delete', target: { type: 'catalog_service', id: serviceId }, details: { business_id: b.business_id } });
  });
  await deps.purge?.(publicCatalogUrls(b.slug));
}

export async function markServiceUsed(tenant: Kysely<CatalogTenantDb>, serviceId: string): Promise<void> {
  await tenant.updateTable('catalog_service').set({ used: true, updated_at: new Date() }).where('service_id', '=', uuidToBin(serviceId)).execute();
}

export async function listServiceVersions(
  deps: ServiceDeps,
  c: Caller,
  serviceId: string,
  opts: { readonly cursor?: string | undefined; readonly limit?: number | undefined } = {},
) {
  const row = await deps.tenant.selectFrom('catalog_service').selectAll().where('service_id', '=', uuidToBin(serviceId)).executeTakeFirst();
  if (!row) throw notFound();
  if (c.branchScope !== null && !isOwner(c)) {
    const branches = await deps.tenant.selectFrom('catalog_service_branch').select(['branch_id', 'available']).where('service_id', '=', row.service_id).execute();
    const ok = Boolean(row.all_branches) || branches.some((b) => Boolean(b.available) && reachesBranch(c, binToUuid(b.branch_id)));
    if (!ok) throw notFound();
  }
  const rows = await deps.tenant
    .selectFrom('catalog_service_version')
    .selectAll()
    .where('service_id', '=', row.service_id)
    .orderBy('number', 'desc')
    .execute();
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  const mapped = rows.map((v) => ({
    service_version_id: binToUuid(v.service_version_id),
    service_id: binToUuid(v.service_id),
    number: Number(v.number),
    duration_min: Number(v.duration_min),
    prep_min: Number(v.prep_min),
    cleanup_min: Number(v.cleanup_min),
    price_kind: v.price_kind,
    price: moneyToJson(moneyFromCents(centsOf(v.amount_cents))),
    valid_from: new Date(v.valid_from).toISOString(),
    status: v.status,
    author_id: binToUuid(v.author_id),
    created_at: new Date(v.created_at).toISOString(),
  }));
  const start = opts.cursor ? Math.max(0, mapped.findIndex((x) => x.service_version_id === opts.cursor) + 1) : 0;
  const page = mapped.slice(start, start + limit);
  return { items: page, next_cursor: start + limit < mapped.length ? page.at(-1)?.service_version_id ?? null : null };
}

export async function uploadServicePhoto(
  deps: ServiceDeps,
  c: Caller,
  serviceId: string,
  input: { readonly body: Buffer; readonly imageUsageDeclared: boolean },
) {
  if (!input.imageUsageDeclared) throw new AppError('catalog.image_usage_required', 422);
  if (!deps.store || !deps.cdnBaseUrl || !deps.maxBytes) throw new AppError('platform.internal_error', 500);
  const row = await deps.tenant.selectFrom('catalog_service').selectAll().where('service_id', '=', uuidToBin(serviceId)).executeTakeFirst();
  if (!row) throw notFound();
  await assertManagerOwnsServiceBranches(deps.tenant, c, row);
  const ids = parseJsonArray<string>(row.photo_media_ids);
  if (ids.length >= 5) throw new AppError('catalog.photo_limit_exceeded', 422);

  const mediaId = newId();
  const up = await uploadImage({ store: deps.store, cdnBaseUrl: deps.cdnBaseUrl, maxBytes: deps.maxBytes }, { tenantId: c.tenantId, mediaId, body: input.body });
  const urlsList = parseJsonArray<{ media_id: string; urls: Record<string, unknown> }>(row.photo_media_urls);
  const nextIds = [...ids, mediaId];
  const nextUrls = [...urlsList, { media_id: mediaId, urls: up.urls }];
  const b = await requireBusinessRef(deps.tenant, c.tenantId, binToUuid(row.business_id), deps.fallback);

  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .updateTable('catalog_service')
      .set({ photo_media_ids: JSON.stringify(nextIds), photo_media_urls: JSON.stringify(nextUrls), updated_at: deps.now?.() ?? new Date() })
      .where('service_id', '=', row.service_id)
      .execute();
    await publishEvent(trx, 'catalog.service.changed.v1', { item_kind: 'service', item_id: serviceId, business_id: b.business_id, state: row.state }, c);
  });
  await deps.purge?.(publicCatalogUrls(b.slug));
  return { media_id: mediaId, urls: up.urls };
}

export async function deleteServicePhoto(deps: ServiceDeps, c: Caller, serviceId: string, mediaId: string): Promise<void> {
  const row = await deps.tenant.selectFrom('catalog_service').selectAll().where('service_id', '=', uuidToBin(serviceId)).executeTakeFirst();
  if (!row) throw notFound();
  await assertManagerOwnsServiceBranches(deps.tenant, c, row);
  const ids = parseJsonArray<string>(row.photo_media_ids);
  if (!ids.includes(mediaId)) throw notFound();
  const urlsList = parseJsonArray<{ media_id: string; urls: Record<string, unknown> }>(row.photo_media_urls);
  const b = await requireBusinessRef(deps.tenant, c.tenantId, binToUuid(row.business_id), deps.fallback);
  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .updateTable('catalog_service')
      .set({
        photo_media_ids: JSON.stringify(ids.filter((id) => id !== mediaId)),
        photo_media_urls: JSON.stringify(urlsList.filter((u) => u.media_id !== mediaId)),
        updated_at: deps.now?.() ?? new Date(),
      })
      .where('service_id', '=', row.service_id)
      .execute();
    await publishEvent(trx, 'catalog.service.changed.v1', { item_kind: 'service', item_id: serviceId, business_id: b.business_id, state: row.state }, c);
  });
  await deps.purge?.(publicCatalogUrls(b.slug));
}

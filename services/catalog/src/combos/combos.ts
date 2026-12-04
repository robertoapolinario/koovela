import type { Kysely, Selectable } from 'kysely';
import { money, subtract, sum, type Money } from '@koovela/platform-money';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { AppError } from '@koovela/platform-errors';
import { requireBusinessRef, type TenancyFallback } from '../business-ref.ts';
import { effectiveServicePriceAt } from '../branches/branches.ts';
import { auditAction, forbidden, isOwner, notFound, publishEvent, reachesBranch, type Caller } from '../context.ts';
import type { CatalogTenantDb, ItemState, Visibility } from '../db.ts';
import { centsOf, moneyFromCents, moneyToJson } from '../services/money.ts';
import { publicCatalogUrls, type Purger } from '../services/services.ts';
import { planVersionInsert, resolveVersionAt, type VersionRecord } from '../versions/versions.ts';
import { allocateComboDiscount } from './discount.ts';

export interface ComboDeps {
  readonly tenant: Kysely<CatalogTenantDb>;
  readonly purge?: Purger | undefined;
  readonly fallback?: TenancyFallback | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface CreateComboInput {
  readonly business_id?: string | undefined;
  readonly name: string;
  readonly steps: readonly string[];
  readonly gap_min?: number | undefined;
  readonly price: Money;
  readonly valid_from?: Date | undefined;
}

export interface UpdateComboInput {
  readonly name?: string | undefined;
  readonly steps?: readonly string[] | undefined;
  readonly gap_min?: number | undefined;
  readonly price?: Money | undefined;
  readonly state?: ItemState | undefined;
  readonly valid_from?: Date | undefined;
}

async function resolveStepsForCreation(
  tenant: Kysely<CatalogTenantDb>,
  businessIdBin: Buffer,
  stepIds: readonly string[],
  at: Date,
) {
  if (stepIds.length < 2 || stepIds.length > 5) {
    throw new AppError('catalog.combo_steps_out_of_range', 422);
  }
  const resolved: {
    readonly service_id: string;
    readonly service_version_id: string;
    readonly name: string;
    readonly duration_min: number;
    readonly visibility: Visibility;
    readonly price: Money;
  }[] = [];

  for (const sid of stepIds) {
    const svc = await tenant
      .selectFrom('catalog_service')
      .selectAll()
      .where('service_id', '=', uuidToBin(sid))
      .where('business_id', '=', businessIdBin)
      .executeTakeFirst();
    if (!svc || svc.state !== 'active') throw new AppError('catalog.combo_steps_out_of_range', 422);

    const vers = await tenant.selectFrom('catalog_service_version').selectAll().where('service_id', '=', svc.service_id).execute();
    const cur = resolveVersionAt(
      vers.map((r) => ({ id: binToUuid(r.service_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
      at,
    )?.row;
    if (!cur) throw new AppError('catalog.combo_steps_out_of_range', 422);
    if (cur.price_kind !== 'fixed') throw new AppError('catalog.combo_requires_fixed_price', 422);
    resolved.push({
      service_id: sid,
      service_version_id: binToUuid(cur.service_version_id),
      name: svc.name,
      duration_min: Number(cur.duration_min),
      visibility: svc.visibility,
      price: moneyFromCents(centsOf(cur.amount_cents)),
    });
  }
  return resolved;
}

async function toComboView(
  deps: ComboDeps,
  combo: Selectable<CatalogTenantDb['catalog_combo']>,
  branchId?: string,
) {
  const at = deps.now?.() ?? new Date();
  const versions = await deps.tenant
    .selectFrom('catalog_combo_version')
    .selectAll()
    .where('combo_id', '=', combo.combo_id)
    .orderBy('number', 'asc')
    .execute();
  const active =
    resolveVersionAt(
      versions.map((r) => ({ id: binToUuid(r.combo_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
      at,
    )?.row ?? versions.at(-1)!;
  const stepRows = await deps.tenant
    .selectFrom('catalog_combo_step')
    .selectAll()
    .where('combo_version_id', '=', active.combo_version_id)
    .orderBy('position', 'asc')
    .execute();

  const stepViews = [];
  let totalDur = Number(active.gap_min) * Math.max(0, stepRows.length - 1);
  let branchSingleSum = money(0n, 'BRL');

  for (const st of stepRows) {
    const svc = await deps.tenant.selectFrom('catalog_service').select(['name']).where('service_id', '=', st.service_id).executeTakeFirstOrThrow();
    const sver = await deps.tenant.selectFrom('catalog_service_version').select(['duration_min', 'amount_cents']).where('service_version_id', '=', st.service_version_id).executeTakeFirstOrThrow();
    totalDur += Number(sver.duration_min);
    if (branchId) {
      const eff = await effectiveServicePriceAt(deps.tenant, binToUuid(st.service_id), branchId, at);
      branchSingleSum = money(branchSingleSum.cents + eff.price.cents, 'BRL');
    } else {
      const latestVer = await deps.tenant
        .selectFrom('catalog_service_version')
        .selectAll()
        .where('service_id', '=', st.service_id)
        .execute();
      const curSingle = resolveVersionAt(
        latestVer.map((r) => ({ id: binToUuid(r.service_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
        at,
      )?.row;
      branchSingleSum = money(branchSingleSum.cents + centsOf(curSingle?.amount_cents ?? sver.amount_cents), 'BRL');
    }
    stepViews.push({
      position: Number(st.position),
      service_id: binToUuid(st.service_id),
      service_version_id: binToUuid(st.service_version_id),
      name: svc.name,
      duration_min: Number(sver.duration_min),
      discount_share: moneyToJson(moneyFromCents(centsOf(st.discount_share_cents))),
    });
  }

  const comboPrice = moneyFromCents(centsOf(active.amount_cents));
  const diffCents = branchSingleSum.cents - comboPrice.cents;
  const warnings: string[] = diffCents <= 0n && centsOf(active.discount_cents) > 0n ? ['catalog.combo_price_above_branch_sum'] : [];

  return {
    combo_id: binToUuid(combo.combo_id),
    combo_version_id: binToUuid(active.combo_version_id),
    business_id: binToUuid(combo.business_id),
    name: combo.name,
    visibility: combo.visibility,
    professional_rule: combo.professional_rule,
    state: combo.state,
    gap_min: Number(active.gap_min),
    total_duration_min: totalDur,
    price: moneyToJson(comboPrice),
    sum_single: moneyToJson(moneyFromCents(centsOf(active.sum_single_cents))),
    discount: moneyToJson(moneyFromCents(centsOf(active.discount_cents))),
    savings: diffCents > 0n ? moneyToJson(moneyFromCents(diffCents)) : null,
    ...(warnings.length ? { warnings } : {}),
    steps: stepViews,
  };
}

export async function listCombos(
  deps: ComboDeps,
  c: Caller,
  opts: { readonly businessId?: string | undefined; readonly branchId?: string | undefined; readonly state?: ItemState | undefined; readonly cursor?: string | undefined; readonly limit?: number | undefined } = {},
) {
  const b = await requireBusinessRef(deps.tenant, c.tenantId, opts.businessId, deps.fallback);
  if (opts.branchId && !reachesBranch(c, opts.branchId)) throw notFound();
  let q = deps.tenant.selectFrom('catalog_combo').selectAll().where('business_id', '=', uuidToBin(b.business_id));
  if (opts.state) q = q.where('state', '=', opts.state);
  const rows = await q.orderBy('name').orderBy('combo_id').execute();
  const views = await Promise.all(rows.map((r) => toComboView(deps, r, opts.branchId)));
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  const start = opts.cursor ? Math.max(0, views.findIndex((x) => x.combo_id === opts.cursor) + 1) : 0;
  const page = views.slice(start, start + limit);
  return { items: page, next_cursor: start + limit < views.length ? page.at(-1)?.combo_id ?? null : null };
}

export async function createCombo(deps: ComboDeps, c: Caller, input: CreateComboInput) {
  if (!isOwner(c)) throw forbidden();
  const gapMin = input.gap_min ?? 0;
  if (!Number.isInteger(gapMin) || gapMin < 0 || gapMin > 15) throw new AppError('catalog.combo_gap_out_of_range', 422);

  const b = await requireBusinessRef(deps.tenant, c.tenantId, input.business_id, deps.fallback);
  const now = deps.now?.() ?? new Date();
  const validFrom = input.valid_from ?? now;
  const steps = await resolveStepsForCreation(deps.tenant, uuidToBin(b.business_id), input.steps, validFrom);
  const sumSingle = sum(steps.map((s) => s.price), 'BRL');
  if (input.price.cents > sumSingle.cents) throw new AppError('catalog.combo_price_above_sum', 422);
  const discount = subtract(sumSingle, input.price);
  const shares = allocateComboDiscount(discount, steps.map((s) => s.price));
  const visibility: Visibility = steps.some((s) => s.visibility === 'internal') ? 'internal' : 'public';

  const comboId = newId();
  const versionId = newId();

  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .insertInto('catalog_combo')
      .values({
        combo_id: uuidToBin(comboId),
        business_id: uuidToBin(b.business_id),
        name: input.name.trim(),
        visibility,
        professional_rule: 'same_for_all',
        state: 'active',
        used: false,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await trx
      .insertInto('catalog_combo_version')
      .values({
        combo_version_id: uuidToBin(versionId),
        combo_id: uuidToBin(comboId),
        number: 1,
        amount_cents: input.price.cents.toString(),
        currency: input.price.currency,
        gap_min: gapMin,
        valid_from: validFrom,
        status: validFrom.getTime() <= now.getTime() ? 'current' : 'scheduled',
        sum_single_cents: sumSingle.cents.toString(),
        discount_cents: discount.cents.toString(),
        author_id: uuidToBin(c.accountId),
        created_at: now,
      })
      .execute();

    for (let i = 0; i < steps.length; i++) {
      await trx
        .insertInto('catalog_combo_step')
        .values({
          combo_version_id: uuidToBin(versionId),
          position: i + 1,
          service_id: uuidToBin(steps[i]!.service_id),
          service_version_id: uuidToBin(steps[i]!.service_version_id),
          discount_share_cents: shares[i]!.cents.toString(),
        })
        .execute();
    }

    await publishEvent(trx, 'catalog.combo.changed.v1', { item_kind: 'combo', item_id: comboId, business_id: b.business_id, version_id: versionId, state: 'active' }, c);
    await auditAction(trx, c, {
      action: 'catalog.combo.manage',
      target: { type: 'catalog_combo', id: comboId },
      details: { business_id: b.business_id, version_id: versionId, amount_cents: input.price.cents.toString(), steps: input.steps.length },
    });
  });

  await deps.purge?.(publicCatalogUrls(b.slug));
  const row = await deps.tenant.selectFrom('catalog_combo').selectAll().where('combo_id', '=', uuidToBin(comboId)).executeTakeFirstOrThrow();
  return toComboView(deps, row);
}

export async function updateCombo(deps: ComboDeps, c: Caller, comboId: string, patch: UpdateComboInput) {
  if (!isOwner(c)) throw forbidden();
  const combo = await deps.tenant.selectFrom('catalog_combo').selectAll().where('combo_id', '=', uuidToBin(comboId)).executeTakeFirst();
  if (!combo) throw notFound();
  const b = await requireBusinessRef(deps.tenant, c.tenantId, binToUuid(combo.business_id), deps.fallback);

  const versions = await deps.tenant.selectFrom('catalog_combo_version').selectAll().where('combo_id', '=', combo.combo_id).orderBy('number', 'asc').execute();
  const latest = versions.at(-1)!;
  const now = deps.now?.() ?? new Date();
  const gapMin = patch.gap_min ?? Number(latest.gap_min);
  if (!Number.isInteger(gapMin) || gapMin < 0 || gapMin > 15) throw new AppError('catalog.combo_gap_out_of_range', 422);

  const existingSteps = await deps.tenant.selectFrom('catalog_combo_step').selectAll().where('combo_version_id', '=', latest.combo_version_id).orderBy('position', 'asc').execute();
  const stepServiceIds = patch.steps ?? existingSteps.map((s) => binToUuid(s.service_id));
  const newPrice = patch.price ?? moneyFromCents(centsOf(latest.amount_cents));
  const needsNewVersion = patch.steps !== undefined || patch.price !== undefined || patch.gap_min !== undefined || patch.valid_from !== undefined;
  const newState: ItemState = patch.state ?? combo.state;

  const validFrom = patch.valid_from ?? now;
  const resolvedSteps = await resolveStepsForCreation(deps.tenant, combo.business_id, stepServiceIds, validFrom);
  const sumSingle = sum(resolvedSteps.map((s) => s.price), 'BRL');
  if (newPrice.cents > sumSingle.cents) throw new AppError('catalog.combo_price_above_sum', 422);
  const discount = subtract(sumSingle, newPrice);
  const shares = allocateComboDiscount(discount, resolvedSteps.map((s) => s.price));
  const newVisibility: Visibility = resolvedSteps.some((s) => s.visibility === 'internal') ? 'internal' : 'public';

  await deps.tenant.transaction().execute(async (trx) => {
    let createdVersionId: string | undefined;
    if (needsNewVersion) {
      const mapped: VersionRecord[] = versions.map((r) => ({
        id: binToUuid(r.combo_version_id),
        number: Number(r.number),
        valid_from: new Date(r.valid_from),
        status: r.status,
        created_at: new Date(r.created_at),
      }));
      const plan = planVersionInsert(mapped, { validFrom, now });
      for (const sid of plan.supersededIds) {
        await trx.updateTable('catalog_combo_version').set({ status: 'superseded' }).where('combo_version_id', '=', uuidToBin(sid)).execute();
      }
      for (const rid of plan.replacedIds) {
        await trx.updateTable('catalog_combo_version').set({ status: 'replaced' }).where('combo_version_id', '=', uuidToBin(rid)).execute();
      }
      createdVersionId = newId();
      await trx
        .insertInto('catalog_combo_version')
        .values({
          combo_version_id: uuidToBin(createdVersionId),
          combo_id: combo.combo_id,
          number: plan.nextNumber,
          amount_cents: newPrice.cents.toString(),
          currency: newPrice.currency,
          gap_min: gapMin,
          valid_from: validFrom,
          status: plan.newStatus,
          sum_single_cents: sumSingle.cents.toString(),
          discount_cents: discount.cents.toString(),
          author_id: uuidToBin(c.accountId),
          created_at: now,
        })
        .execute();
      for (let i = 0; i < resolvedSteps.length; i++) {
        await trx
          .insertInto('catalog_combo_step')
          .values({
            combo_version_id: uuidToBin(createdVersionId),
            position: i + 1,
            service_id: uuidToBin(resolvedSteps[i]!.service_id),
            service_version_id: uuidToBin(resolvedSteps[i]!.service_version_id),
            discount_share_cents: shares[i]!.cents.toString(),
          })
          .execute();
      }
    }

    await trx
      .updateTable('catalog_combo')
      .set({
        name: patch.name !== undefined ? patch.name.trim() : combo.name,
        visibility: newVisibility,
        state: newState,
        updated_at: now,
      })
      .where('combo_id', '=', combo.combo_id)
      .execute();

    const evType = newState === 'inactive' && combo.state !== 'inactive' ? 'catalog.combo.deactivated.v1' : 'catalog.combo.changed.v1';
    await publishEvent(
      trx,
      evType,
      { item_kind: 'combo', item_id: comboId, business_id: b.business_id, state: newState, ...(createdVersionId ? { version_id: createdVersionId } : {}) },
      c,
    );
    await auditAction(trx, c, {
      action: 'catalog.combo.manage',
      target: { type: 'catalog_combo', id: comboId },
      details: { business_id: b.business_id, state: newState, ...(createdVersionId ? { version_id: createdVersionId } : {}) },
    });
  });

  await deps.purge?.(publicCatalogUrls(b.slug));
  const updated = await deps.tenant.selectFrom('catalog_combo').selectAll().where('combo_id', '=', combo.combo_id).executeTakeFirstOrThrow();
  return toComboView(deps, updated);
}

export async function isComboAvailableAtBranch(
  tenant: Kysely<CatalogTenantDb>,
  comboId: string,
  branchId: string,
  at: Date,
): Promise<boolean> {
  const combo = await tenant.selectFrom('catalog_combo').select(['state']).where('combo_id', '=', uuidToBin(comboId)).executeTakeFirst();
  if (!combo || combo.state !== 'active') return false;
  const vers = await tenant.selectFrom('catalog_combo_version').selectAll().where('combo_id', '=', uuidToBin(comboId)).execute();
  const active = resolveVersionAt(
    vers.map((r) => ({ id: binToUuid(r.combo_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
    at,
  )?.row;
  if (!active) return false;
  const steps = await tenant.selectFrom('catalog_combo_step').select('service_id').where('combo_version_id', '=', active.combo_version_id).execute();
  for (const st of steps) {
    const svc = await tenant.selectFrom('catalog_service').select(['state', 'all_branches']).where('service_id', '=', st.service_id).executeTakeFirst();
    if (!svc || svc.state !== 'active') return false;
    const avail = await tenant.selectFrom('catalog_service_branch').select('available').where('service_id', '=', st.service_id).where('branch_id', '=', uuidToBin(branchId)).executeTakeFirst();
    if (!(avail ? Boolean(avail.available) : Boolean(svc.all_branches))) return false;
  }
  return true;
}

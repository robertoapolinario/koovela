import type { Kysely, Selectable } from 'kysely';
import { money, type Money } from '@koovela/platform-money';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { AppError } from '@koovela/platform-errors';
import { requireBusinessRef, type TenancyFallback } from '../business-ref.ts';
import { auditAction, forbidden, isOwner, notFound, publishEvent, type Caller } from '../context.ts';
import type { CatalogTenantDb, ItemState, PackageItemKind, PackageScope, RefundRule, SellChannel, Visibility } from '../db.ts';
import { centsOf, moneyFromCents, moneyToJson } from '../services/money.ts';
import { publicCatalogUrls, type Purger } from '../services/services.ts';
import { planVersionInsert, resolveVersionAt, type VersionRecord } from '../versions/versions.ts';

export interface PackageDeps {
  readonly tenant: Kysely<CatalogTenantDb>;
  readonly purge?: Purger | undefined;
  readonly fallback?: TenancyFallback | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface CreatePackageInput {
  readonly business_id?: string | undefined;
  readonly name: string;
  readonly item_kind: PackageItemKind;
  readonly item_id: string;
  readonly sessions: number;
  readonly price: Money;
  readonly validity_days: number;
  readonly scope: PackageScope;
  readonly refund_rule: RefundRule;
  readonly refund_fee?: Money | undefined;
  readonly valid_from?: Date | undefined;
}

export interface UpdatePackageInput {
  readonly name?: string | undefined;
  readonly sessions?: number | undefined;
  readonly price?: Money | undefined;
  readonly validity_days?: number | undefined;
  readonly scope?: PackageScope | undefined;
  readonly refund_rule?: RefundRule | undefined;
  readonly refund_fee?: Money | null | undefined;
  readonly state?: ItemState | undefined;
  readonly valid_from?: Date | undefined;
}

function assertPackageBounds(sessions: number, validityDays: number, refundRule: RefundRule, refundFee?: Money | null): void {
  if (!Number.isInteger(sessions) || sessions < 2 || sessions > 50) throw new AppError('catalog.package_invalid', 422);
  if (!Number.isInteger(validityDays) || validityDays < 30 || validityDays > 730) throw new AppError('catalog.package_invalid', 422);
  if (refundRule === 'proportional_minus_fee' && (!refundFee || refundFee.cents < 0n)) {
    throw new AppError('catalog.package_invalid', 422);
  }
}

async function resolveIncludedItem(
  tenant: Kysely<CatalogTenantDb>,
  businessIdBin: Buffer,
  itemKind: PackageItemKind,
  itemId: string,
  at: Date,
): Promise<{ readonly visibility: Visibility; readonly singlePrice: Money }> {
  if (itemKind === 'service') {
    const svc = await tenant
      .selectFrom('catalog_service')
      .selectAll()
      .where('service_id', '=', uuidToBin(itemId))
      .where('business_id', '=', businessIdBin)
      .executeTakeFirst();
    if (!svc || svc.state !== 'active') throw new AppError('catalog.package_invalid', 422);
    const vers = await tenant.selectFrom('catalog_service_version').selectAll().where('service_id', '=', svc.service_id).execute();
    const cur = resolveVersionAt(
      vers.map((r) => ({ id: binToUuid(r.service_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
      at,
    )?.row;
    if (!cur) throw new AppError('catalog.package_invalid', 422);
    return { visibility: svc.visibility, singlePrice: moneyFromCents(centsOf(cur.amount_cents)) };
  }

  const combo = await tenant
    .selectFrom('catalog_combo')
    .selectAll()
    .where('combo_id', '=', uuidToBin(itemId))
    .where('business_id', '=', businessIdBin)
    .executeTakeFirst();
  if (!combo || combo.state !== 'active') throw new AppError('catalog.package_invalid', 422);
  const vers = await tenant.selectFrom('catalog_combo_version').selectAll().where('combo_id', '=', combo.combo_id).execute();
  const cur = resolveVersionAt(
    vers.map((r) => ({ id: binToUuid(r.combo_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
    at,
  )?.row;
  if (!cur) throw new AppError('catalog.package_invalid', 422);
  return { visibility: combo.visibility, singlePrice: moneyFromCents(centsOf(cur.amount_cents)) };
}

async function toPackageView(deps: PackageDeps, pkg: Selectable<CatalogTenantDb['catalog_package']>) {
  const at = deps.now?.() ?? new Date();
  const versions = await deps.tenant
    .selectFrom('catalog_package_version')
    .selectAll()
    .where('package_id', '=', pkg.package_id)
    .orderBy('number', 'asc')
    .execute();
  const active =
    resolveVersionAt(
      versions.map((r) => ({ id: binToUuid(r.package_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
      at,
    )?.row ?? versions.at(-1)!;
  const price = moneyFromCents(centsOf(active.amount_cents));
  const sessions = BigInt(active.sessions);
  const perSession = money(price.cents / sessions, 'BRL');
  const fee = active.refund_fee_cents !== null ? moneyFromCents(centsOf(active.refund_fee_cents)) : null;

  let savings: Money | null = null;
  try {
    const item = await resolveIncludedItem(deps.tenant, pkg.business_id, pkg.item_kind, binToUuid(pkg.item_id), at);
    const totalSingle = item.singlePrice.cents * sessions;
    if (totalSingle > price.cents) savings = moneyFromCents(totalSingle - price.cents);
  } catch {
    // Item pode ter sido inativado posteriormente; pacotes já existentes continuam listáveis.
  }

  return {
    package_id: binToUuid(pkg.package_id),
    package_version_id: binToUuid(active.package_version_id),
    business_id: binToUuid(pkg.business_id),
    name: pkg.name,
    item_kind: pkg.item_kind,
    item_id: binToUuid(pkg.item_id),
    visibility: pkg.visibility,
    sell_channel: pkg.sell_channel,
    state: pkg.state,
    sessions: Number(active.sessions),
    price: moneyToJson(price),
    price_per_session: moneyToJson(perSession),
    savings: savings ? moneyToJson(savings) : null,
    validity_days: Number(active.validity_days),
    scope: active.scope,
    refund_rule: active.refund_rule,
    refund_fee: fee ? moneyToJson(fee) : null,
  };
}

export async function listPackages(
  deps: PackageDeps,
  c: Caller,
  opts: { readonly businessId?: string | undefined; readonly state?: ItemState | undefined; readonly cursor?: string | undefined; readonly limit?: number | undefined } = {},
) {
  const b = await requireBusinessRef(deps.tenant, c.tenantId, opts.businessId, deps.fallback);
  let q = deps.tenant.selectFrom('catalog_package').selectAll().where('business_id', '=', uuidToBin(b.business_id));
  if (opts.state) q = q.where('state', '=', opts.state);
  const rows = await q.orderBy('name').orderBy('package_id').execute();
  const views = await Promise.all(rows.map((r) => toPackageView(deps, r)));
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  const start = opts.cursor ? Math.max(0, views.findIndex((x) => x.package_id === opts.cursor) + 1) : 0;
  const page = views.slice(start, start + limit);
  return { items: page, next_cursor: start + limit < views.length ? page.at(-1)?.package_id ?? null : null };
}

export async function createPackage(deps: PackageDeps, c: Caller, input: CreatePackageInput) {
  if (!isOwner(c)) throw forbidden();
  assertPackageBounds(input.sessions, input.validity_days, input.refund_rule, input.refund_fee);

  const b = await requireBusinessRef(deps.tenant, c.tenantId, input.business_id, deps.fallback);
  const now = deps.now?.() ?? new Date();
  const validFrom = input.valid_from ?? now;
  const item = await resolveIncludedItem(deps.tenant, uuidToBin(b.business_id), input.item_kind, input.item_id, validFrom);

  // Saúde ([D47]): preço nunca divulgado → venda estritamente presencial (on_site_only).
  const sellChannel: SellChannel = b.price_display === 'never' ? 'on_site_only' : 'online_and_on_site';
  const pkgId = newId();
  const verId = newId();
  const feeCents = input.refund_rule === 'proportional_minus_fee' && input.refund_fee ? input.refund_fee.cents.toString() : null;

  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .insertInto('catalog_package')
      .values({
        package_id: uuidToBin(pkgId),
        business_id: uuidToBin(b.business_id),
        name: input.name.trim(),
        item_kind: input.item_kind,
        item_id: uuidToBin(input.item_id),
        visibility: item.visibility,
        sell_channel: sellChannel,
        state: 'active',
        used: false,
        created_at: now,
        updated_at: now,
      })
      .execute();

    await trx
      .insertInto('catalog_package_version')
      .values({
        package_version_id: uuidToBin(verId),
        package_id: uuidToBin(pkgId),
        number: 1,
        sessions: input.sessions,
        amount_cents: input.price.cents.toString(),
        currency: input.price.currency,
        validity_days: input.validity_days,
        scope: input.scope,
        refund_rule: input.refund_rule,
        refund_fee_cents: feeCents,
        valid_from: validFrom,
        status: validFrom.getTime() <= now.getTime() ? 'current' : 'scheduled',
        author_id: uuidToBin(c.accountId),
        created_at: now,
      })
      .execute();

    await publishEvent(trx, 'catalog.package.changed.v1', { item_kind: 'package', item_id: pkgId, business_id: b.business_id, version_id: verId, state: 'active' }, c);
    await auditAction(trx, c, {
      action: 'catalog.package.manage',
      target: { type: 'catalog_package', id: pkgId },
      details: { business_id: b.business_id, version_id: verId, sessions: input.sessions, amount_cents: input.price.cents.toString(), sell_channel: sellChannel },
    });
  });

  await deps.purge?.(publicCatalogUrls(b.slug));
  const row = await deps.tenant.selectFrom('catalog_package').selectAll().where('package_id', '=', uuidToBin(pkgId)).executeTakeFirstOrThrow();
  return toPackageView(deps, row);
}

export async function updatePackage(deps: PackageDeps, c: Caller, packageId: string, patch: UpdatePackageInput) {
  if (!isOwner(c)) throw forbidden();
  const pkg = await deps.tenant.selectFrom('catalog_package').selectAll().where('package_id', '=', uuidToBin(packageId)).executeTakeFirst();
  if (!pkg) throw notFound();
  const b = await requireBusinessRef(deps.tenant, c.tenantId, binToUuid(pkg.business_id), deps.fallback);

  const versions = await deps.tenant.selectFrom('catalog_package_version').selectAll().where('package_id', '=', pkg.package_id).orderBy('number', 'asc').execute();
  const latest = versions.at(-1)!;
  const now = deps.now?.() ?? new Date();

  const sessions = patch.sessions ?? Number(latest.sessions);
  const validityDays = patch.validity_days ?? Number(latest.validity_days);
  const refundRule = patch.refund_rule ?? latest.refund_rule;
  const price = patch.price ?? moneyFromCents(centsOf(latest.amount_cents));
  const scope = patch.scope ?? latest.scope;
  const refundFee = patch.refund_fee !== undefined ? patch.refund_fee : latest.refund_fee_cents !== null ? moneyFromCents(centsOf(latest.refund_fee_cents)) : null;
  assertPackageBounds(sessions, validityDays, refundRule, refundFee);

  const needsNewVersion =
    patch.sessions !== undefined ||
    patch.price !== undefined ||
    patch.validity_days !== undefined ||
    patch.scope !== undefined ||
    patch.refund_rule !== undefined ||
    patch.refund_fee !== undefined ||
    patch.valid_from !== undefined;
  const newState: ItemState = patch.state ?? pkg.state;
  const validFrom = patch.valid_from ?? now;

  await deps.tenant.transaction().execute(async (trx) => {
    let createdVersionId: string | undefined;
    if (needsNewVersion) {
      const mapped: VersionRecord[] = versions.map((r) => ({
        id: binToUuid(r.package_version_id),
        number: Number(r.number),
        valid_from: new Date(r.valid_from),
        status: r.status,
        created_at: new Date(r.created_at),
      }));
      const plan = planVersionInsert(mapped, { validFrom, now });
      for (const sid of plan.supersededIds) {
        await trx.updateTable('catalog_package_version').set({ status: 'superseded' }).where('package_version_id', '=', uuidToBin(sid)).execute();
      }
      for (const rid of plan.replacedIds) {
        await trx.updateTable('catalog_package_version').set({ status: 'replaced' }).where('package_version_id', '=', uuidToBin(rid)).execute();
      }
      createdVersionId = newId();
      await trx
        .insertInto('catalog_package_version')
        .values({
          package_version_id: uuidToBin(createdVersionId),
          package_id: pkg.package_id,
          number: plan.nextNumber,
          sessions,
          amount_cents: price.cents.toString(),
          currency: price.currency,
          validity_days: validityDays,
          scope,
          refund_rule: refundRule,
          refund_fee_cents: refundRule === 'proportional_minus_fee' && refundFee ? refundFee.cents.toString() : null,
          valid_from: validFrom,
          status: plan.newStatus,
          author_id: uuidToBin(c.accountId),
          created_at: now,
        })
        .execute();
    }

    await trx
      .updateTable('catalog_package')
      .set({ name: patch.name !== undefined ? patch.name.trim() : pkg.name, state: newState, updated_at: now })
      .where('package_id', '=', pkg.package_id)
      .execute();

    const evType = newState === 'inactive' && pkg.state !== 'inactive' ? 'catalog.package.deactivated.v1' : 'catalog.package.changed.v1';
    await publishEvent(
      trx,
      evType,
      { item_kind: 'package', item_id: packageId, business_id: b.business_id, state: newState, ...(createdVersionId ? { version_id: createdVersionId } : {}) },
      c,
    );
    await auditAction(trx, c, {
      action: 'catalog.package.manage',
      target: { type: 'catalog_package', id: packageId },
      details: { business_id: b.business_id, state: newState, ...(createdVersionId ? { version_id: createdVersionId } : {}) },
    });
  });

  await deps.purge?.(publicCatalogUrls(b.slug));
  const row = await deps.tenant.selectFrom('catalog_package').selectAll().where('package_id', '=', pkg.package_id).executeTakeFirstOrThrow();
  return toPackageView(deps, row);
}

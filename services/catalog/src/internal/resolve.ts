import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { notFound } from '../context.ts';
import type { CatalogTenantDb } from '../db.ts';
import { recordVersionAtLatency } from '../metrics.ts';
import { centsOf, moneyFromCents, moneyToJson } from '../services/money.ts';
import { resolveVersionAt } from '../versions/versions.ts';

export interface InternalCache {
  get(key: string): Promise<string | null>;
  set(key: string, val: string, ttlSec: number): Promise<unknown>;
}

export interface InternalDeps {
  readonly tenant: Kysely<CatalogTenantDb>;
  readonly tenantId: string;
  readonly cache?: InternalCache | undefined;
}

/**
 * Contratos internos (T028, T035, T041; REQ-CAT-021/032):
 *   - `getServiceVersionAt`: versão vigente em `at` + preço efetivo da filial (≤ 10 ms p95);
 *   - `getPackageVersionAt`: versão vigente do pacote em `at`;
 *   - `getVersionById`: qualquer versão imutável pelo identificador (para congelamento);
 *   - `getComboPlan`: etapas ordenadas para o motor de agenda (008).
 */
export async function getServiceVersionAt(deps: InternalDeps, serviceId: string, branchId: string, at: Date) {
  const start = performance.now();
  const cacheKey = `catalog:v1:${deps.tenantId}:svc:${serviceId}:br:${branchId}:${at.getTime()}`;
  if (deps.cache) {
    const cached = await deps.cache.get(cacheKey).catch(() => null);
    if (cached) {
      recordVersionAtLatency(performance.now() - start);
      return JSON.parse(cached) as Record<string, unknown>;
    }
  }

  const svc = await deps.tenant.selectFrom('catalog_service').select(['service_id', 'name', 'state']).where('service_id', '=', uuidToBin(serviceId)).executeTakeFirst();
  if (!svc) throw notFound();

  const avail = await deps.tenant.selectFrom('catalog_service_branch').select('available').where('service_id', '=', svc.service_id).where('branch_id', '=', uuidToBin(branchId)).executeTakeFirst();
  if (avail && !avail.available) throw new AppError('platform.not_found', 404);

  const vers = await deps.tenant.selectFrom('catalog_service_version').selectAll().where('service_id', '=', svc.service_id).execute();
  const svcVer = resolveVersionAt(
    vers.map((r) => ({ id: binToUuid(r.service_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
    at,
  )?.row;
  if (!svcVer) throw notFound();

  const bVers = await deps.tenant
    .selectFrom('catalog_branch_price_version')
    .selectAll()
    .where('service_id', '=', svc.service_id)
    .where('branch_id', '=', uuidToBin(branchId))
    .execute();
  const brVer = resolveVersionAt(
    bVers.map((r) => ({ id: binToUuid(r.version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
    at,
  )?.row;

  const hasOverride = brVer && brVer.amount_cents !== null;
  const price = hasOverride ? moneyFromCents(centsOf(brVer.amount_cents!)) : moneyFromCents(centsOf(svcVer.amount_cents));
  const out = {
    service_id: serviceId,
    name: svc.name,
    service_version_id: binToUuid(svcVer.service_version_id),
    branch_price_version_id: hasOverride ? binToUuid(brVer.version_id) : null,
    duration_min: Number(svcVer.duration_min),
    prep_min: Number(svcVer.prep_min),
    cleanup_min: Number(svcVer.cleanup_min),
    price_kind: svcVer.price_kind,
    price: moneyToJson(price),
  };

  if (deps.cache) {
    await deps.cache.set(cacheKey, JSON.stringify(out), 30).catch(() => undefined);
  }
  recordVersionAtLatency(performance.now() - start);
  return out;
}

export async function getPackageVersionAt(deps: InternalDeps, packageId: string, at: Date) {
  const pkg = await deps.tenant.selectFrom('catalog_package').selectAll().where('package_id', '=', uuidToBin(packageId)).executeTakeFirst();
  if (!pkg) throw notFound();
  const vers = await deps.tenant.selectFrom('catalog_package_version').selectAll().where('package_id', '=', pkg.package_id).execute();
  const pkgVer = resolveVersionAt(
    vers.map((r) => ({ id: binToUuid(r.package_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
    at,
  )?.row;
  if (!pkgVer) throw notFound();

  let itemVersionId: string | undefined;
  if (pkg.item_kind === 'service') {
    const svers = await deps.tenant.selectFrom('catalog_service_version').selectAll().where('service_id', '=', pkg.item_id).execute();
    itemVersionId = resolveVersionAt(
      svers.map((r) => ({ id: binToUuid(r.service_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
      at,
    )?.id;
  } else {
    const cvers = await deps.tenant.selectFrom('catalog_combo_version').selectAll().where('combo_id', '=', pkg.item_id).execute();
    itemVersionId = resolveVersionAt(
      cvers.map((r) => ({ id: binToUuid(r.combo_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
      at,
    )?.id;
  }
  if (!itemVersionId) throw notFound();

  const fee = pkgVer.refund_fee_cents !== null ? moneyFromCents(centsOf(pkgVer.refund_fee_cents)) : null;
  return {
    package_id: packageId,
    package_version_id: binToUuid(pkgVer.package_version_id),
    business_id: binToUuid(pkg.business_id),
    ...(typeof pkg.name === 'string' ? { name: pkg.name } : {}),
    ...(typeof pkg.state === 'string' ? { state: pkg.state } : {}),
    item_kind: pkg.item_kind,
    item_id: binToUuid(pkg.item_id),
    item_version_id: itemVersionId,
    sessions: Number(pkgVer.sessions),
    price: moneyToJson(moneyFromCents(centsOf(pkgVer.amount_cents))),
    validity_days: Number(pkgVer.validity_days),
    scope: pkgVer.scope,
    sell_channel: pkg.sell_channel,
    refund_rule: pkgVer.refund_rule,
    refund_fee: fee ? moneyToJson(fee) : null,
  };
}

export async function getComboPlan(deps: InternalDeps, comboId: string, _branchId: string, at: Date) {
  const combo = await deps.tenant.selectFrom('catalog_combo').selectAll().where('combo_id', '=', uuidToBin(comboId)).executeTakeFirst();
  if (!combo) throw notFound();
  const vers = await deps.tenant.selectFrom('catalog_combo_version').selectAll().where('combo_id', '=', combo.combo_id).execute();
  const cver = resolveVersionAt(
    vers.map((r) => ({ id: binToUuid(r.combo_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
    at,
  )?.row;
  if (!cver) throw notFound();

  const stepRows = await deps.tenant.selectFrom('catalog_combo_step').selectAll().where('combo_version_id', '=', cver.combo_version_id).orderBy('position', 'asc').execute();
  const steps = [];
  for (let i = 0; i < stepRows.length; i++) {
    const st = stepRows[i]!;
    const sv = await deps.tenant.selectFrom('catalog_service_version').selectAll().where('service_version_id', '=', st.service_version_id).executeTakeFirstOrThrow();
    steps.push({
      position: Number(st.position),
      service_id: binToUuid(st.service_id),
      service_version_id: binToUuid(st.service_version_id),
      duration_min: Number(sv.duration_min),
      // REQ-CAT-031: preparo só antes da 1ª etapa; limpeza só depois da última.
      prep_min: i === 0 ? Number(sv.prep_min) : 0,
      cleanup_min: i === stepRows.length - 1 ? Number(sv.cleanup_min) : 0,
      discount_share: moneyToJson(moneyFromCents(centsOf(st.discount_share_cents))),
    });
  }

  return {
    combo_version_id: binToUuid(cver.combo_version_id),
    name: combo.name,
    professional_rule: combo.professional_rule,
    gap_min: Number(cver.gap_min),
    price: moneyToJson(moneyFromCents(centsOf(cver.amount_cents))),
    steps,
  };
}

export async function getVersionById(deps: InternalDeps, versionId: string) {
  const cacheKey = `catalog:ver:${deps.tenantId}:${versionId}`;
  if (deps.cache) {
    const cached = await deps.cache.get(cacheKey).catch(() => null);
    if (cached) return JSON.parse(cached) as Record<string, unknown>;
  }
  const vidBin = uuidToBin(versionId);
  let out: Record<string, unknown> | undefined;

  const sv = await deps.tenant.selectFrom('catalog_service_version').selectAll().where('service_version_id', '=', vidBin).executeTakeFirst();
  if (sv) {
    out = {
      kind: 'service',
      version_id: versionId,
      data: {
        service_id: binToUuid(sv.service_id),
        service_version_id: versionId,
        branch_price_version_id: null,
        duration_min: Number(sv.duration_min),
        prep_min: Number(sv.prep_min),
        cleanup_min: Number(sv.cleanup_min),
        price_kind: sv.price_kind,
        price: moneyToJson(moneyFromCents(centsOf(sv.amount_cents))),
      },
    };
  }

  if (!out) {
    const bp = await deps.tenant.selectFrom('catalog_branch_price_version').selectAll().where('version_id', '=', vidBin).executeTakeFirst();
    if (bp) {
      const svMatch = resolveVersionAt(
        (await deps.tenant.selectFrom('catalog_service_version').selectAll().where('service_id', '=', bp.service_id).execute()).map((r) => ({
          id: binToUuid(r.service_version_id),
          number: Number(r.number),
          valid_from: new Date(r.valid_from),
          status: r.status,
          created_at: new Date(r.created_at),
          row: r,
        })),
        new Date(bp.valid_from),
      )?.row;
      const amt = bp.amount_cents !== null ? centsOf(bp.amount_cents) : svMatch ? centsOf(svMatch.amount_cents) : 0n;
      out = {
        kind: 'branch_price',
        version_id: versionId,
        data: {
          service_id: binToUuid(bp.service_id),
          service_version_id: svMatch ? binToUuid(svMatch.service_version_id) : versionId,
          branch_price_version_id: versionId,
          duration_min: Number(svMatch?.duration_min ?? 30),
          prep_min: Number(svMatch?.prep_min ?? 0),
          cleanup_min: Number(svMatch?.cleanup_min ?? 0),
          price_kind: svMatch?.price_kind ?? 'fixed',
          price: moneyToJson(moneyFromCents(amt)),
        },
      };
    }
  }

  if (!out) {
    const cv = await deps.tenant.selectFrom('catalog_combo_version').selectAll().where('combo_version_id', '=', vidBin).executeTakeFirst();
    if (cv) {
      const combo = await deps.tenant.selectFrom('catalog_combo').selectAll().where('combo_id', '=', cv.combo_id).executeTakeFirstOrThrow();
      const stepRows = await deps.tenant.selectFrom('catalog_combo_step').selectAll().where('combo_version_id', '=', cv.combo_version_id).orderBy('position', 'asc').execute();
      const steps = [];
      for (let i = 0; i < stepRows.length; i++) {
        const st = stepRows[i]!;
        const sver = await deps.tenant.selectFrom('catalog_service_version').selectAll().where('service_version_id', '=', st.service_version_id).executeTakeFirstOrThrow();
        steps.push({
          position: Number(st.position),
          service_id: binToUuid(st.service_id),
          service_version_id: binToUuid(st.service_version_id),
          duration_min: Number(sver.duration_min),
          prep_min: i === 0 ? Number(sver.prep_min) : 0,
          cleanup_min: i === stepRows.length - 1 ? Number(sver.cleanup_min) : 0,
          discount_share: moneyToJson(moneyFromCents(centsOf(st.discount_share_cents))),
        });
      }
      out = {
        kind: 'combo',
        version_id: versionId,
        data: {
          combo_version_id: versionId,
          professional_rule: combo.professional_rule,
          gap_min: Number(cv.gap_min),
          price: moneyToJson(moneyFromCents(centsOf(cv.amount_cents))),
          steps,
        },
      };
    }
  }

  if (!out) {
    const pv = await deps.tenant.selectFrom('catalog_package_version').selectAll().where('package_version_id', '=', vidBin).executeTakeFirst();
    if (pv) {
      const pkg = await deps.tenant.selectFrom('catalog_package').selectAll().where('package_id', '=', pv.package_id).executeTakeFirstOrThrow();
      const fee = pv.refund_fee_cents !== null ? moneyFromCents(centsOf(pv.refund_fee_cents)) : null;
      out = {
        kind: 'package',
        version_id: versionId,
        data: {
          package_id: binToUuid(pkg.package_id),
          package_version_id: versionId,
          item_kind: pkg.item_kind,
          item_id: binToUuid(pkg.item_id),
          item_version_id: versionId,
          sessions: Number(pv.sessions),
          price: moneyToJson(moneyFromCents(centsOf(pv.amount_cents))),
          validity_days: Number(pv.validity_days),
          scope: pv.scope,
          sell_channel: pkg.sell_channel,
          refund_rule: pv.refund_rule,
          refund_fee: fee ? moneyToJson(fee) : null,
        },
      };
    }
  }

  if (!out) throw notFound();
  if (deps.cache) {
    await deps.cache.set(cacheKey, JSON.stringify(out), 86400).catch(() => undefined);
  }
  return out;
}

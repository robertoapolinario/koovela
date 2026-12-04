import type { Kysely } from 'kysely';
import { money } from '@koovela/platform-money';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { listBusinessBranches, resolveBusinessBySlug, type TenancyFallback } from '../business-ref.ts';
import { effectiveServicePriceAt } from '../branches/branches.ts';
import { isComboAvailableAtBranch } from '../combos/combos.ts';
import { notFound } from '../context.ts';
import type { CatalogTenantDb, PackageItemKind } from '../db.ts';
import { centsOf, moneyFromCents, moneyToJson } from '../services/money.ts';
import { resolveVersionAt } from '../versions/versions.ts';

export interface PublicDeps {
  readonly tenant: Kysely<CatalogTenantDb>;
  readonly tenantId: string;
  readonly fallback?: TenancyFallback | undefined;
  readonly now?: (() => Date) | undefined;
}

function photoUrlsOf(raw: unknown): string[] {
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? (JSON.parse(raw) as unknown[]) : [];
  return arr
    .map((x) => {
      const urls = (x as { urls?: { webp?: Record<string, string>; avif?: Record<string, string> } }).urls;
      return urls?.webp?.['768'] ?? urls?.webp?.['320'] ?? urls?.webp?.['1280'] ?? Object.values(urls?.webp ?? urls?.avif ?? {})[0] ?? '';
    })
    .filter(Boolean);
}

/**
 * Catálogo público por filial (T047; REQ-CAT-006/040/050/051):
 *   - apenas itens ativos com `visibility = 'public'` e disponíveis na filial;
 *   - pacotes com `sell_channel = 'on_site_only'` (saúde) ficam omitidos da vitrine anônima;
 *   - em `price_display = 'never'` (saúde), NENHUM campo monetário (`price`, `price_kind`,
 *     `price_per_session`, `savings`, `refund_fee`) aparece no JSON retornado.
 */
export async function getPublicCatalog(deps: PublicDeps, slug: string, branchIdParam?: string) {
  const b = await resolveBusinessBySlug(deps.tenant, deps.tenantId, slug, deps.fallback);
  if (!b || b.state !== 'published') throw notFound();
  const branches = await listBusinessBranches(deps.tenant, b.business_id);
  const activeBranches = branches.filter((x) => x.state === 'active');
  const chosenBranch = branchIdParam ? activeBranches.find((x) => x.branch_id === branchIdParam) : activeBranches[0];
  const branchId = chosenBranch?.branch_id ?? branchIdParam;
  const now = deps.now?.() ?? new Date();
  const hideMoney = b.price_display === 'never';

  const groupsRows = await deps.tenant
    .selectFrom('catalog_service_group')
    .selectAll()
    .where('business_id', '=', uuidToBin(b.business_id))
    .orderBy('position')
    .orderBy('group_id')
    .execute();

  const servicesRows = await deps.tenant
    .selectFrom('catalog_service')
    .selectAll()
    .where('business_id', '=', uuidToBin(b.business_id))
    .where('state', '=', 'active')
    .where('visibility', '=', 'public')
    .orderBy('position')
    .orderBy('name')
    .execute();

  const serviceById = new Map<string, { name: string; price: bigint; duration: number }>();
  const serviceGroups = new Map<string, Record<string, unknown>[]>();
  const defaultGroupItems: Record<string, unknown>[] = [];

  if (servicesRows.length > 0) {
    const svcBins = servicesRows.map((s) => s.service_id);
    const [allAvailRows, allSvcVers, allBrPrices] = await Promise.all([
      branchId
        ? deps.tenant.selectFrom('catalog_service_branch').selectAll().where('service_id', 'in', svcBins).where('branch_id', '=', uuidToBin(branchId)).execute()
        : Promise.resolve([]),
      deps.tenant.selectFrom('catalog_service_version').selectAll().where('service_id', 'in', svcBins).execute(),
      branchId
        ? deps.tenant.selectFrom('catalog_branch_price_version').selectAll().where('service_id', 'in', svcBins).where('branch_id', '=', uuidToBin(branchId)).execute()
        : Promise.resolve([]),
    ]);

    const availMap = new Map(allAvailRows.map((r) => [binToUuid(r.service_id), Boolean(r.available)]));
    const svcVerMap = new Map<string, typeof allSvcVers>();
    for (const r of allSvcVers) {
      const k = binToUuid(r.service_id);
      const arr = svcVerMap.get(k);
      if (arr) arr.push(r);
      else svcVerMap.set(k, [r]);
    }
    const brVerMap = new Map<string, typeof allBrPrices>();
    for (const r of allBrPrices) {
      const k = binToUuid(r.service_id);
      const arr = brVerMap.get(k);
      if (arr) arr.push(r);
      else brVerMap.set(k, [r]);
    }

    for (const s of servicesRows) {
      const sid = binToUuid(s.service_id);
      if (branchId) {
        const available = availMap.has(sid) ? availMap.get(sid)! : Boolean(s.all_branches);
        if (!available) continue;
      }
      const vers = svcVerMap.get(sid) ?? [];
      const cur = resolveVersionAt(
        vers.map((r) => ({ id: binToUuid(r.service_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
        now,
      )?.row;
      if (!cur) continue;

      let effectivePrice = moneyFromCents(centsOf(cur.amount_cents));
      if (branchId) {
        const bVers = brVerMap.get(sid) ?? [];
        const brVer = resolveVersionAt(
          bVers.map((r) => ({ id: binToUuid(r.version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
          now,
        )?.row;
        if (brVer && brVer.amount_cents !== null) effectivePrice = moneyFromCents(centsOf(brVer.amount_cents));
      }

      serviceById.set(sid, { name: s.name, price: effectivePrice.cents, duration: Number(cur.duration_min) });
      const item: Record<string, unknown> = {
        kind: 'service',
        id: sid,
        name: s.name,
        duration_min: Number(cur.duration_min),
        photos: photoUrlsOf(s.photo_media_urls),
      };
      if (!hideMoney) {
        item.price = moneyToJson(effectivePrice);
        item.price_kind = cur.price_kind;
      }
      const gid = s.group_id ? binToUuid(s.group_id) : null;
      if (gid) {
        if (!serviceGroups.has(gid)) serviceGroups.set(gid, []);
        serviceGroups.get(gid)!.push(item);
      } else {
        defaultGroupItems.push(item);
      }
    }
  }

  const outGroups: { name: string; items: Record<string, unknown>[] }[] = [];
  for (const g of groupsRows) {
    const items = serviceGroups.get(binToUuid(g.group_id)) ?? [];
    if (items.length > 0) outGroups.push({ name: g.name, items });
  }
  if (defaultGroupItems.length > 0) outGroups.push({ name: 'Serviços', items: defaultGroupItems });

  // Combos públicos disponíveis na filial
  const comboRows = await deps.tenant
    .selectFrom('catalog_combo')
    .selectAll()
    .where('business_id', '=', uuidToBin(b.business_id))
    .where('state', '=', 'active')
    .where('visibility', '=', 'public')
    .orderBy('name')
    .execute();
  const comboItems: Record<string, unknown>[] = [];
  const comboPriceById = new Map<string, bigint>();
  for (const c of comboRows) {
    const cid = binToUuid(c.combo_id);
    if (branchId && !(await isComboAvailableAtBranch(deps.tenant, cid, branchId, now))) continue;
    const cvers = await deps.tenant.selectFrom('catalog_combo_version').selectAll().where('combo_id', '=', c.combo_id).execute();
    const cver = resolveVersionAt(
      cvers.map((r) => ({ id: binToUuid(r.combo_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
      now,
    )?.row;
    if (!cver) continue;
    const steps = await deps.tenant.selectFrom('catalog_combo_step').selectAll().where('combo_version_id', '=', cver.combo_version_id).orderBy('position', 'asc').execute();
    let totalDur = Number(cver.gap_min) * Math.max(0, steps.length - 1);
    let branchSum = 0n;
    for (const st of steps) {
      const sver = await deps.tenant.selectFrom('catalog_service_version').select('duration_min').where('service_version_id', '=', st.service_version_id).executeTakeFirstOrThrow();
      totalDur += Number(sver.duration_min);
      const cachedSvc = serviceById.get(binToUuid(st.service_id));
      if (cachedSvc) branchSum += cachedSvc.price;
      else if (branchId) branchSum += (await effectiveServicePriceAt(deps.tenant, binToUuid(st.service_id), branchId, now)).price.cents;
    }
    const comboPrice = centsOf(cver.amount_cents);
    comboPriceById.set(cid, comboPrice);
    const item: Record<string, unknown> = { kind: 'combo', id: cid, name: c.name, duration_min: totalDur, photos: [] };
    if (!hideMoney) {
      item.price = moneyToJson(moneyFromCents(comboPrice));
      item.price_kind = 'fixed';
      if (branchSum > comboPrice) item.savings = moneyToJson(moneyFromCents(branchSum - comboPrice));
    }
    comboItems.push(item);
  }
  if (comboItems.length > 0) outGroups.push({ name: 'Combos', items: comboItems });

  // Pacotes públicos com venda online (`online_and_on_site`); saúde `on_site_only` fica fora da vitrine pública.
  const pkgRows = await deps.tenant
    .selectFrom('catalog_package')
    .selectAll()
    .where('business_id', '=', uuidToBin(b.business_id))
    .where('state', '=', 'active')
    .where('visibility', '=', 'public')
    .where('sell_channel', '=', 'online_and_on_site')
    .orderBy('name')
    .execute();
  const pkgItems: Record<string, unknown>[] = [];
  for (const p of pkgRows) {
    if (p.sell_channel === 'on_site_only') continue;
    const pid = binToUuid(p.package_id);
    const pvers = await deps.tenant.selectFrom('catalog_package_version').selectAll().where('package_id', '=', p.package_id).execute();
    const pver = resolveVersionAt(
      pvers.map((r) => ({ id: binToUuid(r.package_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
      now,
    )?.row;
    if (!pver) continue;
    const itemId = binToUuid(p.item_id);
    if (p.item_kind === 'service' && !serviceById.has(itemId)) continue;
    if (p.item_kind === 'combo' && !comboPriceById.has(itemId)) continue;

    const totalCents = centsOf(pver.amount_cents);
    const sessions = BigInt(pver.sessions);
    const singleCents = p.item_kind === 'service' ? serviceById.get(itemId)!.price : comboPriceById.get(itemId)!;
    const totalSingle = singleCents * sessions;
    const item: Record<string, unknown> = {
      kind: 'package',
      id: pid,
      name: p.name,
      duration_min: p.item_kind === 'service' ? serviceById.get(itemId)!.duration : 0,
      sessions: Number(pver.sessions),
      validity_days: Number(pver.validity_days),
      sell_channel: p.sell_channel,
      photos: [],
    };
    if (!hideMoney) {
      item.price = moneyToJson(moneyFromCents(totalCents));
      item.price_kind = 'fixed';
      item.price_per_session = moneyToJson(money(totalCents / sessions, 'BRL'));
      if (totalSingle > totalCents) item.savings = moneyToJson(moneyFromCents(totalSingle - totalCents));
    }
    pkgItems.push(item);
  }
  if (pkgItems.length > 0) outGroups.push({ name: 'Pacotes de sessões', items: pkgItems });

  return { price_display: b.price_display, groups: outGroups };
}

export async function getPublicCatalogItem(
  deps: PublicDeps,
  slug: string,
  itemKind: PackageItemKind | 'package',
  itemId: string,
  branchIdParam?: string,
) {
  const b = await resolveBusinessBySlug(deps.tenant, deps.tenantId, slug, deps.fallback);
  if (!b || b.state !== 'published') throw notFound();
  const branches = await listBusinessBranches(deps.tenant, b.business_id);
  const activeBranches = branches.filter((x) => x.state === 'active');
  const branchId = branchIdParam ?? activeBranches[0]?.branch_id;
  const now = deps.now?.() ?? new Date();
  const hideMoney = b.price_display === 'never';

  if (itemKind === 'service') {
    const svc = await deps.tenant
      .selectFrom('catalog_service')
      .selectAll()
      .where('service_id', '=', uuidToBin(itemId))
      .where('business_id', '=', uuidToBin(b.business_id))
      .where('state', '=', 'active')
      .where('visibility', '=', 'public')
      .executeTakeFirst();
    if (!svc) throw notFound();
    const offeredBranches = [];
    let chosenEff: Awaited<ReturnType<typeof effectiveServicePriceAt>> | undefined;
    for (const br of activeBranches) {
      const eff = await effectiveServicePriceAt(deps.tenant, itemId, br.branch_id, now);
      if (eff.available) offeredBranches.push({ branch_id: br.branch_id, name: br.name, slug: br.slug });
      if (br.branch_id === branchId) chosenEff = eff;
    }
    if (branchId && (!chosenEff || !chosenEff.available)) throw notFound();
    const eff = chosenEff ?? (await effectiveServicePriceAt(deps.tenant, itemId, activeBranches[0]?.branch_id ?? '', now).catch(() => undefined));
    const vers = await deps.tenant.selectFrom('catalog_service_version').selectAll().where('service_id', '=', svc.service_id).execute();
    const cur = eff?.serviceVersionRow ?? resolveVersionAt(vers.map((r) => ({ id: binToUuid(r.service_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })), now)?.row;
    if (!cur) throw notFound();

    const out: Record<string, unknown> = {
      kind: 'service',
      id: itemId,
      name: svc.name,
      description: svc.description,
      duration_min: Number(cur.duration_min),
      photos: photoUrlsOf(svc.photo_media_urls),
      price_display: b.price_display,
      branches: offeredBranches,
    };
    if (!hideMoney) {
      out.price = moneyToJson(eff ? eff.price : moneyFromCents(centsOf(cur.amount_cents)));
      out.price_kind = cur.price_kind;
    }
    return out;
  }

  if (itemKind === 'combo') {
    const combo = await deps.tenant
      .selectFrom('catalog_combo')
      .selectAll()
      .where('combo_id', '=', uuidToBin(itemId))
      .where('business_id', '=', uuidToBin(b.business_id))
      .where('state', '=', 'active')
      .where('visibility', '=', 'public')
      .executeTakeFirst();
    if (!combo) throw notFound();
    const offeredBranches = [];
    for (const br of activeBranches) {
      if (await isComboAvailableAtBranch(deps.tenant, itemId, br.branch_id, now)) {
        offeredBranches.push({ branch_id: br.branch_id, name: br.name, slug: br.slug });
      }
    }
    if (branchId && !offeredBranches.some((x) => x.branch_id === branchId)) throw notFound();
    const cvers = await deps.tenant.selectFrom('catalog_combo_version').selectAll().where('combo_id', '=', combo.combo_id).execute();
    const cver = resolveVersionAt(cvers.map((r) => ({ id: binToUuid(r.combo_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })), now)?.row;
    if (!cver) throw notFound();
    const stepRows = await deps.tenant.selectFrom('catalog_combo_step').selectAll().where('combo_version_id', '=', cver.combo_version_id).orderBy('position', 'asc').execute();
    const steps = [];
    let totalDur = Number(cver.gap_min) * Math.max(0, stepRows.length - 1);
    let branchSum = 0n;
    for (const st of stepRows) {
      const svc = await deps.tenant.selectFrom('catalog_service').select('name').where('service_id', '=', st.service_id).executeTakeFirstOrThrow();
      const sver = await deps.tenant.selectFrom('catalog_service_version').select(['duration_min', 'amount_cents']).where('service_version_id', '=', st.service_version_id).executeTakeFirstOrThrow();
      totalDur += Number(sver.duration_min);
      if (branchId) branchSum += (await effectiveServicePriceAt(deps.tenant, binToUuid(st.service_id), branchId, now)).price.cents;
      else branchSum += centsOf(sver.amount_cents);
      steps.push({ position: Number(st.position), service_id: binToUuid(st.service_id), name: svc.name, duration_min: Number(sver.duration_min) });
    }
    const comboPrice = centsOf(cver.amount_cents);
    const out: Record<string, unknown> = {
      kind: 'combo',
      id: itemId,
      name: combo.name,
      description: '',
      duration_min: totalDur,
      photos: [],
      price_display: b.price_display,
      branches: offeredBranches,
      steps,
    };
    if (!hideMoney) {
      out.price = moneyToJson(moneyFromCents(comboPrice));
      out.price_kind = 'fixed';
      if (branchSum > comboPrice) out.savings = moneyToJson(moneyFromCents(branchSum - comboPrice));
    }
    return out;
  }

  const pkg = await deps.tenant
    .selectFrom('catalog_package')
    .selectAll()
    .where('package_id', '=', uuidToBin(itemId))
    .where('business_id', '=', uuidToBin(b.business_id))
    .where('state', '=', 'active')
    .where('visibility', '=', 'public')
    .executeTakeFirst();
  if (!pkg || pkg.sell_channel === 'on_site_only' || hideMoney) throw notFound();
  const pvers = await deps.tenant.selectFrom('catalog_package_version').selectAll().where('package_id', '=', pkg.package_id).execute();
  const pver = resolveVersionAt(pvers.map((r) => ({ id: binToUuid(r.package_version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })), now)?.row;
  if (!pver) throw notFound();
  const pkgPrice = centsOf(pver.amount_cents);
  const sessions = BigInt(pver.sessions);
  return {
    kind: 'package',
    id: itemId,
    name: pkg.name,
    description: '',
    duration_min: 0,
    photos: [],
    price_display: b.price_display,
    branches: activeBranches.map((br) => ({ branch_id: br.branch_id, name: br.name, slug: br.slug })),
    sessions: Number(pver.sessions),
    validity_days: Number(pver.validity_days),
    sell_channel: pkg.sell_channel,
    price: moneyToJson(moneyFromCents(pkgPrice)),
    price_kind: 'fixed',
    price_per_session: moneyToJson(money(pkgPrice / sessions, 'BRL')),
    refund_rule: pver.refund_rule,
    refund_fee: pver.refund_fee_cents !== null ? moneyToJson(moneyFromCents(centsOf(pver.refund_fee_cents))) : null,
  };
}

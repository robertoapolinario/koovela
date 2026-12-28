import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { EngagementPorts } from '../../clients/ports.ts';
import type { TeamCaller } from '../../http/caller.ts';
import type { Enabled } from '../../release-flag.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { hashFullPhone, normalizeName } from '../record/record.ts';

export interface BaseQueryFilter {
  readonly businessId?: string | undefined;
  readonly branchId?: string | undefined;
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
}

export interface ConsumerBaseItem {
  readonly consumer_id: string;
  readonly business_id: string;
  readonly display_name: string | null;
  readonly phone_masked: string | null;
  readonly preferred_name: string | null;
  readonly visits_12m: number;
  readonly no_shows_12m: number;
  readonly last_visit_at: string | null;
  readonly has_active_alert: boolean;
}

export interface BaseServiceDeps {
  readonly spaces: EngagementSpaces;
  readonly enabled: () => Promise<Enabled>;
  readonly ports: () => EngagementPorts;
}

function isPhoneSearch(q: string): boolean {
  const digits = q.replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 13 && /^[\d+\s()-]+$/.test(q.trim());
}

/**
 * Base de consumidores (spec 020 US6, T036; REQ-ANO-044/045, SC-007).
 * - Busca por prefixo de nome (`display_name_norm`) ou celular completo via hash (`phone_hash`).
 * - NUNCA busca por texto de anotação ou alerta.
 * - Gerente restrito à própria filial (`branchScope`).
 */
export async function listConsumerBase(deps: BaseServiceDeps, caller: TeamCaller, filter: BaseQueryFilter) {
  const check = await deps.enabled();
  if (!check(caller.tenantId)) throw new AppError('platform.not_found', 404);
  if (caller.actorKind === 'support' || caller.roles.includes('support') || caller.roles.includes('sre')) {
    throw new AppError('authz.forbidden', 403);
  }
  const businesses = await deps.ports().businesses(caller.tenantId);
  const biz = filter.businessId ? businesses.find((b) => b.business_id === filter.businessId) : businesses[0];
  if (!biz) throw new AppError('platform.not_found', 404);

  const isManagerOnly = caller.roles.includes('manager') && !caller.roles.includes('owner');
  const allowedBranches = isManagerOnly && caller.branchScope?.length ? caller.branchScope : null;
  const effectiveBranchIds = filter.branchId
    ? allowedBranches && !allowedBranches.includes(filter.branchId)
      ? []
      : [filter.branchId]
    : allowedBranches;

  if (effectiveBranchIds && effectiveBranchIds.length === 0) {
    return { items: [] as ConsumerBaseItem[] };
  }

  const tdb = deps.spaces.tenant(caller.tenantId);
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);

  let sumQuery = tdb
    .selectFrom('engagement_records_summary')
    .selectAll()
    .where('business_id', '=', uuidToBin(biz.business_id));
  if (effectiveBranchIds) {
    sumQuery = sumQuery.where(
      'branch_id',
      'in',
      effectiveBranchIds.map((id) => uuidToBin(id)),
    );
  }
  const summaries = await sumQuery.execute();
  const allowedConsumerIds = new Set(summaries.map((s) => binToUuid(s.consumer_id)));

  let profQuery = tdb
    .selectFrom('engagement_records_profile')
    .selectAll()
    .where('business_id', '=', uuidToBin(biz.business_id))
    .limit(limit * 4);

  const qTrim = filter.q?.trim();
  if (qTrim) {
    if (isPhoneSearch(qTrim)) {
      profQuery = profQuery.where('phone_hash', '=', hashFullPhone(qTrim));
    } else {
      profQuery = profQuery.where('display_name_norm', 'like', `${normalizeName(qTrim)}%`);
    }
  }
  const profiles = await profQuery.execute();

  const summaryByConsumer = new Map<string, { visits: number; noShows: number; lastVisit: Date | null; hasAlert: boolean }>();
  for (const s of summaries) {
    const cid = binToUuid(s.consumer_id);
    const prev = summaryByConsumer.get(cid) ?? { visits: 0, noShows: 0, lastVisit: null, hasAlert: false };
    const lv = s.last_visit_at && (!prev.lastVisit || s.last_visit_at > prev.lastVisit) ? s.last_visit_at : prev.lastVisit;
    summaryByConsumer.set(cid, {
      visits: prev.visits + Number(s.visits_12m),
      noShows: prev.noShows + Number(s.no_shows_12m),
      lastVisit: lv,
      hasAlert: prev.hasAlert || Boolean(Number(s.has_active_alert)),
    });
  }

  const items: ConsumerBaseItem[] = [];
  for (const p of profiles) {
    const cid = binToUuid(p.consumer_id);
    if (effectiveBranchIds && !allowedConsumerIds.has(cid)) continue;
    const sum = summaryByConsumer.get(cid);
    items.push({
      consumer_id: cid,
      business_id: biz.business_id,
      display_name: p.display_name,
      phone_masked: p.phone_masked,
      preferred_name: p.preferred_name,
      visits_12m: sum?.visits ?? 0,
      no_shows_12m: sum?.noShows ?? 0,
      last_visit_at: sum?.lastVisit ? sum.lastVisit.toISOString() : null,
      has_active_alert: sum?.hasAlert ?? false,
    });
    if (items.length >= limit) break;
  }

  return { items };
}

import { record } from '@koovela/platform-audit';
import { matrix } from '@koovela/platform-authz';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Selectable } from 'kysely';
import type { SchedulingGlobalDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { retryOnTakenVersion } from './next-version.ts';

/** O que cada negócio pode configurar na regra de horário ocioso (PEN-18), definido pela Gestão na G29 (D61). */
export interface IdleLimits {
  readonly discount_bps_max: number;
  readonly lead_min_hours: number;
  readonly lead_max_hours: number;
  readonly max_offers_per_consumer_week: number;
  readonly eligible_since_days_max: number;
}

export interface IdleLimitsVersion extends IdleLimits {
  readonly version: number;
  /** Nulo nos valores iniciais. */
  readonly author_id: string | null;
  readonly created_at: string;
}

/** Pessoa da Gestão com perfil Growth ou SRE. */
export interface AdminCaller {
  readonly accountId: string;
  readonly profile: 'growth' | 'sre';
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
}

const HISTORY = 50;
const ACTION = 'scheduling.idle_limits.update';

const toVersion = (r: Selectable<SchedulingGlobalDb['scheduling_idle_platform_limits']>): IdleLimitsVersion => ({
  version: r.version,
  discount_bps_max: r.max_discount_bps,
  lead_min_hours: r.lead_min_hours,
  lead_max_hours: r.lead_max_hours,
  max_offers_per_consumer_week: r.max_offers_per_week,
  eligible_since_days_max: r.eligible_since_days,
  author_id: r.created_by && binToUuid(r.created_by),
  created_at: new Date(r.created_at).toISOString(),
});

/** Da versão mais nova para a mais antiga; a primeira é a que vale. */
export async function listIdleLimits(platform: Kysely<SchedulingGlobalDb>, limit = HISTORY): Promise<IdleLimitsVersion[]> {
  return (await platform.selectFrom('scheduling_idle_platform_limits').selectAll().orderBy('version', 'desc').limit(limit).execute()).map(toVersion);
}

export async function currentIdleLimits(platform: Kysely<SchedulingGlobalDb>): Promise<IdleLimitsVersion> {
  const [current] = await listIdleLimits(platform, 1);
  if (!current) throw new Error('horário ocioso sem limites da plataforma');
  return current;
}

/** Grava a versão seguinte e o registro na trilha na mesma transação. Sem segunda aprovação (D61). */
export async function saveIdleLimits(platform: Kysely<SchedulingGlobalDb>, caller: AdminCaller, limits: IdleLimits, justification: string, now: Date): Promise<IdleLimitsVersion> {
  return retryOnTakenVersion(() => platform.transaction().execute(async (trx) => {
    const latest = await trx.selectFrom('scheduling_idle_platform_limits').select('version').orderBy('version', 'desc').limit(1).executeTakeFirst();
    const version = (latest?.version ?? 0) + 1;
    await trx
      .insertInto('scheduling_idle_platform_limits')
      .values({
        version,
        max_discount_bps: limits.discount_bps_max,
        lead_min_hours: limits.lead_min_hours,
        lead_max_hours: limits.lead_max_hours,
        max_offers_per_week: limits.max_offers_per_consumer_week,
        eligible_since_days: limits.eligible_since_days_max,
        created_by: uuidToBin(caller.accountId),
        created_at: now,
      })
      .execute();
    const category = matrix.actions[ACTION]?.audit_category;
    if (!category) throw new Error(`ação ${ACTION} sem audit_category na matriz`);
    await record(trx as never, DOMAIN, {
      category,
      action: ACTION,
      result: 'allowed',
      actor: { id: caller.accountId, profile: caller.profile },
      tenantId: null,
      target: { type: 'scheduling_idle_platform_limits', id: String(version) },
      justification,
      ip: caller.ip,
      requestId: caller.requestId,
      correlationId: caller.correlationId,
      details: { ...limits },
    });
    return { ...limits, version, author_id: caller.accountId, created_at: now.toISOString() };
  }));
}

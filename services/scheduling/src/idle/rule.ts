import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Selectable } from 'kysely';
import type { SchedulingPorts } from '../clients/index.ts';
import type { BusinessSummaryView } from '../clients/tenancy.ts';
import { auditAction, notFound, publishEvent, type Caller } from '../context.ts';
import type { SchedulingGlobalDb, SchedulingTenantDb } from '../db.ts';
import { currentIdleLimits, type IdleLimits } from './limits.ts';
import { retryOnTakenVersion } from './next-version.ts';

export interface TimeWindow {
  readonly from: string;
  readonly to: string;
}

/** Regra de horário ocioso do negócio (REQ-FIL-030). Lista vazia de serviços, profissionais, dias ou faixas vale "todos". */
export interface IdleRule {
  readonly enabled: boolean;
  /** Serviços e combos. */
  readonly service_ids: readonly string[];
  readonly professional_ids: readonly string[];
  /** 1 é segunda, 7 é domingo. */
  readonly weekdays: readonly number[];
  readonly time_windows: readonly TimeWindow[];
  readonly lead_min_hours: number;
  readonly lead_max_hours: number;
  readonly discount_bps: number;
  readonly eligible_since_days: number;
  readonly max_offers_per_consumer_week: number;
}

export type IdleRulePatch = { readonly enabled: boolean } & { readonly [K in Exclude<keyof IdleRule, 'enabled'>]?: IdleRule[K] | undefined };

export interface IdleRuleView {
  readonly business_id: string;
  /** Falso em saúde: ali a regra não existe (PEN-06). */
  readonly allowed: boolean;
  readonly rule: (IdleRule & { readonly version: number; readonly valid_from: string }) | null;
  readonly limits: IdleLimits;
  /** Taxa vigente da Koovela (012, G26); nula enquanto não houver configuração aprovada. */
  // eslint-disable-next-line koovela/no-number-money -- pontos-base inteiros
  readonly idle_fee_bps: number | null;
}

export interface IdleRuleDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly platform: Kysely<SchedulingGlobalDb>;
  readonly ports: Pick<SchedulingPorts, 'tenancy' | 'payments'>;
  readonly now?: (() => Date) | undefined;
}

type RuleRow = Selectable<SchedulingTenantDb['scheduling_idle_rule_version']>;
const listOf = <T>(v: unknown): T[] => (typeof v === 'string' ? JSON.parse(v) : v) as T[];

export const ruleOf = (r: RuleRow): IdleRule => ({
  enabled: Boolean(Number(r.enabled)),
  service_ids: listOf<string>(r.service_ids),
  professional_ids: listOf<string>(r.professional_ids),
  weekdays: listOf<number>(r.weekdays),
  time_windows: listOf<TimeWindow>(r.time_windows),
  lead_min_hours: r.lead_min_hours,
  lead_max_hours: r.lead_max_hours,
  discount_bps: r.discount_bps,
  eligible_since_days: r.eligible_since_days,
  max_offers_per_consumer_week: r.max_offers_per_consumer_week,
});

const latest = (db: Kysely<SchedulingTenantDb>, businessId: string) =>
  db.selectFrom('scheduling_idle_rule_version').selectAll().where('business_id', '=', uuidToBin(businessId)).orderBy('number', 'desc').limit(1);

/** A versão que vale agora; nula se o negócio nunca gravou uma. */
export const currentIdleRule = (db: Kysely<SchedulingTenantDb>, businessId: string): Promise<RuleRow | undefined> => latest(db, businessId).executeTakeFirst();

/** O limite que a Gestão reduziu depois vale já na oferta seguinte, mesmo que o negócio não regrave a regra. */
export function withinLimits(rule: IdleRule, limits: IdleLimits): IdleRule {
  return {
    ...rule,
    discount_bps: Math.min(rule.discount_bps, limits.discount_bps_max),
    lead_min_hours: Math.max(rule.lead_min_hours, limits.lead_min_hours),
    lead_max_hours: Math.min(rule.lead_max_hours, limits.lead_max_hours),
    eligible_since_days: Math.min(rule.eligible_since_days, limits.eligible_since_days_max),
    max_offers_per_consumer_week: Math.min(rule.max_offers_per_consumer_week, limits.max_offers_per_consumer_week),
  };
}

function assertWithinLimits(rule: IdleRule, limits: IdleLimits): void {
  const allowed = withinLimits(rule, limits);
  const field = (Object.keys(allowed) as (keyof IdleRule)[]).find((k) => allowed[k] !== rule[k]);
  if (field) throw new AppError('idle.exceeds_platform_limits', 422, { errors: [{ pointer: `/body/${field}`, code: 'idle.exceeds_platform_limits', detail: 'Fora do limite da plataforma' }] });
}

export async function ownBusiness(deps: IdleRuleDeps, tenantId: string, businessId: string): Promise<BusinessSummaryView> {
  const business = (await deps.ports.tenancy.getBusinessesSummary({ tenantId })).find((b) => b.business_id === businessId);
  if (!business) throw notFound();
  return business;
}

const feeOf = async (deps: IdleRuleDeps): Promise<number | null> => {
  // Sem a taxa a tela diz que ela está indisponível; isso não impede ver nem salvar a regra.
  return (await deps.ports.payments?.getIdleFeeBps?.().catch(() => null)) ?? null;
};

async function viewOf(deps: IdleRuleDeps, business: BusinessSummaryView, row: RuleRow | undefined, limits: IdleLimits): Promise<IdleRuleView> {
  const { discount_bps_max, lead_min_hours, lead_max_hours, max_offers_per_consumer_week, eligible_since_days_max } = limits;
  return {
    business_id: business.business_id,
    allowed: !business.health_restrictions,
    rule: row && !business.health_restrictions ? { ...ruleOf(row), version: row.number, valid_from: new Date(row.valid_from).toISOString() } : null,
    limits: { discount_bps_max, lead_min_hours, lead_max_hours, max_offers_per_consumer_week, eligible_since_days_max },
    idle_fee_bps: await feeOf(deps),
  };
}

export async function getIdleRule(deps: IdleRuleDeps, tenantId: string, businessId: string): Promise<IdleRuleView> {
  const business = await ownBusiness(deps, tenantId, businessId);
  return viewOf(deps, business, await currentIdleRule(deps.tenant, businessId), await currentIdleLimits(deps.platform));
}

/** Grava uma versão nova (T028). O que não vier no pedido continua como estava, ou no limite da plataforma na primeira vez. */
export async function saveIdleRule(deps: IdleRuleDeps, c: Caller, businessId: string, patch: IdleRulePatch): Promise<IdleRuleView> {
  const business = await ownBusiness(deps, c.tenantId, businessId);
  if (business.health_restrictions) throw new AppError('idle.not_allowed_in_health', 409);
  const limits = await currentIdleLimits(deps.platform);
  const now = deps.now?.() ?? new Date();

  const row = await retryOnTakenVersion(() => deps.tenant.transaction().execute(async (trx) => {
    const before = await latest(trx, businessId).executeTakeFirst();
    const base: IdleRule = before
      ? ruleOf(before)
      : {
          enabled: false,
          service_ids: [],
          professional_ids: [],
          weekdays: [],
          time_windows: [],
          lead_min_hours: limits.lead_min_hours,
          lead_max_hours: limits.lead_max_hours,
          discount_bps: 0,
          eligible_since_days: limits.eligible_since_days_max,
          max_offers_per_consumer_week: limits.max_offers_per_consumer_week,
        };
    const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<IdleRule>;
    const rule: IdleRule = { ...base, ...given };
    if (rule.lead_max_hours <= rule.lead_min_hours || (rule.enabled && rule.discount_bps < 1)) {
      throw new AppError('platform.validation_failed', 422, { errors: [{ pointer: rule.lead_max_hours <= rule.lead_min_hours ? '/body/lead_max_hours' : '/body/discount_bps', code: 'invalid_value', detail: 'Valor inválido' }] });
    }
    // Desligar vale sempre, mesmo com a regra antiga acima de um limite que a Gestão reduziu.
    if (rule.enabled) assertWithinLimits(rule, limits);
    const next: RuleRow = {
      version_id: uuidToBin(newId()),
      business_id: uuidToBin(businessId),
      number: (before?.number ?? 0) + 1,
      ...rule,
      service_ids: JSON.stringify(rule.service_ids),
      professional_ids: JSON.stringify(rule.professional_ids),
      weekdays: JSON.stringify(rule.weekdays),
      time_windows: JSON.stringify(rule.time_windows),
      valid_from: now,
      author_id: uuidToBin(c.accountId),
    };
    await trx.insertInto('scheduling_idle_rule_version').values(next).execute();
    await publishEvent(trx, 'scheduling.idle_rule.changed.v1', { business_id: businessId, version: next.number, enabled: rule.enabled, discount_bps: rule.discount_bps }, c);
    await auditAction(trx, c, { action: 'scheduling.idle_rule.update', target: { type: 'business', id: businessId }, details: { version: next.number, enabled: rule.enabled, discount_bps: rule.discount_bps } });
    return next;
  }));
  return viewOf(deps, business, row, limits);
}

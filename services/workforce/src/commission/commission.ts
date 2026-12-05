import type { Kysely, Selectable } from 'kysely';
import { calculateCommission, resolveCommissionRule, type CommissionLevel, type CommissionRuleCandidate } from '@koovela/domain-commission';
import { AppError } from '@koovela/platform-errors';
import { money, type Money } from '@koovela/platform-money';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { auditAction, forbidden, isManager, isOwner, notFound, publishEvent, reachesBranch, type Caller } from '../context.ts';
import type { CommissionBase, WorkforceTenantDb } from '../db.ts';
import { centsOf, moneyToJson, type JsonMoney } from '../money.ts';
import type { WorkforcePorts } from '../ports.ts';

/**
 * Regras versionadas e cálculo de comissão (US5, US6; REQ-EQP-040..045, REQ-EQP-060..061):
 * - Configuração de base do negócio (`full`/`discounted`, `deduct_payment_fees`): exclusiva do
 *   Proprietário (D17), versionada para nunca retroagir sobre histórico passado.
 * - Regras versionadas em 4 níveis (`professional_service > service > professional > business`).
 * - Simulação e cotação interna delegam ao núcleo puro `@koovela/domain-commission`.
 */
export interface CommissionDeps {
  readonly tenant: Kysely<WorkforceTenantDb>;
  readonly ports: WorkforcePorts;
  readonly now?: (() => Date) | undefined;
}

export interface CommissionSettingsView {
  readonly settings_id: string;
  readonly version_id: string;
  readonly business_id: string;
  readonly base: CommissionBase;
  readonly deduct_payment_fees: boolean;
  readonly valid_from: string;
}

export interface CommissionRuleView {
  readonly rule_id: string;
  readonly version_id: string;
  readonly business_id: string;
  readonly level: CommissionLevel;
  readonly professional_id: string | null;
  readonly service_id: string | null;
  readonly rate_bps: number;
  readonly owner_share_bps: number | null;
  readonly floor: JsonMoney | null;
  readonly cap: JsonMoney | null;
  readonly valid_from: string;
  readonly valid_to: string | null;
}

const mapSettings = (r: Selectable<WorkforceTenantDb['workforce_commission_settings']>): CommissionSettingsView => ({
  settings_id: binToUuid(r.settings_id),
  version_id: binToUuid(r.version_id),
  business_id: binToUuid(r.business_id),
  base: r.base,
  deduct_payment_fees: Boolean(Number(r.deduct_payment_fees)),
  valid_from: new Date(r.valid_from).toISOString(),
});

const mapRule = (r: Selectable<WorkforceTenantDb['workforce_commission_rule']>): CommissionRuleView => ({
  rule_id: binToUuid(r.rule_id),
  version_id: binToUuid(r.version_id),
  business_id: binToUuid(r.business_id),
  level: r.level,
  professional_id: r.professional_id ? binToUuid(r.professional_id) : null,
  service_id: r.service_id ? binToUuid(r.service_id) : null,
  rate_bps: Number(r.rate_bps),
  owner_share_bps: r.owner_share_bps !== null ? Number(r.owner_share_bps) : null,
  floor: r.floor_cents !== null ? moneyToJson(money(centsOf(r.floor_cents), 'BRL')) : null,
  cap: r.cap_cents !== null ? moneyToJson(money(centsOf(r.cap_cents), 'BRL')) : null,
  valid_from: new Date(r.valid_from).toISOString(),
  valid_to: r.valid_to ? new Date(r.valid_to).toISOString() : null,
});

export async function getCommissionSettings(tenant: Kysely<WorkforceTenantDb>, businessId: string) {
  const rows = await tenant
    .selectFrom('workforce_commission_settings')
    .selectAll()
    .where('business_id', '=', uuidToBin(businessId))
    .orderBy('valid_from', 'desc')
    .orderBy('created_at', 'desc')
    .execute();
  const history = rows.map(mapSettings);
  const now = Date.now();
  const current = history.find((h) => new Date(h.valid_from).getTime() <= now) ??
    history[0] ?? {
      settings_id: businessId,
      version_id: businessId,
      business_id: businessId,
      base: 'discounted' as const,
      deduct_payment_fees: false,
      valid_from: new Date(0).toISOString(),
    };
  return { current, history };
}

export async function setCommissionSettings(
  deps: CommissionDeps,
  c: Caller,
  input: { readonly business_id: string; readonly base: CommissionBase; readonly deduct_payment_fees?: boolean | undefined; readonly valid_from?: string | undefined },
): Promise<CommissionSettingsView> {
  if (!isOwner(c)) throw forbidden();
  const now = deps.now?.() ?? new Date();
  const validFrom = input.valid_from ? new Date(input.valid_from) : now;
  const bizBin = uuidToBin(input.business_id);
  const existing = await deps.tenant
    .selectFrom('workforce_commission_settings')
    .select('settings_id')
    .where('business_id', '=', bizBin)
    .executeTakeFirst();
  const settingsId = existing ? binToUuid(existing.settings_id) : newId();
  const versionId = newId();

  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .insertInto('workforce_commission_settings')
      .values({
        settings_id: uuidToBin(settingsId),
        version_id: uuidToBin(versionId),
        business_id: bizBin,
        base: input.base,
        deduct_payment_fees: Boolean(input.deduct_payment_fees),
        valid_from: validFrom,
        author_id: uuidToBin(c.accountId),
      })
      .execute();
    await publishEvent(
      trx,
      'workforce.commission_settings.changed.v1',
      {
        settings_id: settingsId,
        version_id: versionId,
        business_id: input.business_id,
        base: input.base,
        valid_from: validFrom.toISOString(),
      },
      c,
    );
    await auditAction(trx, c, {
      action: 'workforce.commission.settings.update',
      target: { type: 'commission_settings', id: versionId },
      details: { business_id: input.business_id, base: input.base, deduct_payment_fees: Boolean(input.deduct_payment_fees) },
    });
  });

  return {
    settings_id: settingsId,
    version_id: versionId,
    business_id: input.business_id,
    base: input.base,
    deduct_payment_fees: Boolean(input.deduct_payment_fees),
    valid_from: validFrom.toISOString(),
  };
}

export async function listCommissionRules(
  tenant: Kysely<WorkforceTenantDb>,
  c: Caller,
  opts: { readonly businessId?: string | undefined; readonly professionalId?: string | undefined } = {},
): Promise<CommissionRuleView[]> {
  let q = tenant.selectFrom('workforce_commission_rule').selectAll().orderBy('valid_from', 'desc').orderBy('created_at', 'desc');
  if (opts.businessId) q = q.where('business_id', '=', uuidToBin(opts.businessId));
  if (opts.professionalId) q = q.where('professional_id', '=', uuidToBin(opts.professionalId));
  const rows = await q.execute();
  if (c.branchScope === null) return rows.map(mapRule);
  // Gerente vê regras globais do negócio ou de colaboradores das suas filiais
  const scopedPros = await tenant
    .selectFrom('workforce_professional_branch')
    .select('professional_id')
    .where('branch_id', 'in', c.branchScope.map(uuidToBin))
    .execute();
  const allowPros = new Set(scopedPros.map((p) => binToUuid(p.professional_id)));
  return rows.filter((r) => r.professional_id === null || allowPros.has(binToUuid(r.professional_id))).map(mapRule);
}

export async function upsertCommissionRule(
  deps: CommissionDeps,
  c: Caller,
  input: {
    readonly business_id: string;
    readonly level: CommissionLevel;
    readonly professional_id?: string | undefined;
    readonly service_id?: string | undefined;
    readonly rate_bps: number;
    readonly owner_share_bps?: number | undefined;
    readonly floor?: Money | null | undefined;
    readonly cap?: Money | null | undefined;
    readonly valid_from?: string | undefined;
  },
): Promise<CommissionRuleView> {
  if (!isOwner(c) && !isManager(c)) throw forbidden();
  if (input.level === 'business' && (input.professional_id || input.service_id)) throw new AppError('workforce.rule_invalid', 422);
  if (input.level === 'professional' && (!input.professional_id || input.service_id)) throw new AppError('workforce.rule_invalid', 422);
  if (input.level === 'service' && (!input.service_id || input.professional_id)) throw new AppError('workforce.rule_invalid', 422);
  if (input.level === 'professional_service' && (!input.professional_id || !input.service_id)) throw new AppError('workforce.rule_invalid', 422);

  if (isManager(c)) {
    if (!input.professional_id) throw forbidden();
    const proBranches = (await deps.tenant.selectFrom('workforce_professional_branch').select('branch_id').where('professional_id', '=', uuidToBin(input.professional_id)).execute()).map((b) => binToUuid(b.branch_id));
    if (!proBranches.some((bid) => reachesBranch(c, bid))) throw notFound();
  }

  const floorCents = input.floor ? input.floor.cents : null;
  const capCents = input.cap ? input.cap.cents : null;
  if (floorCents !== null && capCents !== null && floorCents > capCents) throw new AppError('workforce.commission_floor_gt_cap', 422);

  const now = deps.now?.() ?? new Date();
  const validFrom = input.valid_from ? new Date(input.valid_from) : now;
  const bizBin = uuidToBin(input.business_id);
  const proBin = input.professional_id ? uuidToBin(input.professional_id) : null;
  const svcBin = input.service_id ? uuidToBin(input.service_id) : null;

  // Encontra regra lógica anterior da mesma chave (para manter rule_id e encerrar versão prévia em valid_from)
  let q = deps.tenant.selectFrom('workforce_commission_rule').selectAll().where('business_id', '=', bizBin).where('level', '=', input.level);
  q = proBin ? q.where('professional_id', '=', proBin) : q.where('professional_id', 'is', null);
  q = svcBin ? q.where('service_id', '=', svcBin) : q.where('service_id', 'is', null);
  const prev = await q.orderBy('valid_from', 'desc').execute();

  const ruleId = prev[0] ? binToUuid(prev[0].rule_id) : newId();
  const versionId = newId();

  await deps.tenant.transaction().execute(async (trx) => {
    for (const p of prev) {
      if (p.valid_to === null && new Date(p.valid_from).getTime() <= validFrom.getTime()) {
        await trx.updateTable('workforce_commission_rule').set({ valid_to: validFrom }).where('version_id', '=', p.version_id).execute();
      }
    }
    await trx
      .insertInto('workforce_commission_rule')
      .values({
        rule_id: uuidToBin(ruleId),
        version_id: uuidToBin(versionId),
        business_id: bizBin,
        level: input.level,
        professional_id: proBin,
        service_id: svcBin,
        rate_bps: input.rate_bps,
        owner_share_bps: input.owner_share_bps ?? null,
        floor_cents: floorCents,
        cap_cents: capCents,
        valid_from: validFrom,
        valid_to: null,
        author_id: uuidToBin(c.accountId),
      })
      .execute();

    await publishEvent(
      trx,
      'workforce.commission_rule.published.v1',
      { rule_id: ruleId, version_id: versionId, level: input.level, valid_from: validFrom.toISOString() },
      c,
    );
    await auditAction(trx, c, {
      action: 'workforce.commission.rule.update',
      target: { type: 'commission_rule', id: versionId },
      details: { level: input.level, rate_bps: input.rate_bps, valid_from: validFrom.toISOString() },
    });
  });

  return {
    rule_id: ruleId,
    version_id: versionId,
    business_id: input.business_id,
    level: input.level,
    professional_id: input.professional_id ?? null,
    service_id: input.service_id ?? null,
    rate_bps: input.rate_bps,
    owner_share_bps: input.owner_share_bps ?? null,
    floor: floorCents !== null ? moneyToJson(money(floorCents, 'BRL')) : null,
    cap: capCents !== null ? moneyToJson(money(capCents, 'BRL')) : null,
    valid_from: validFrom.toISOString(),
    valid_to: null,
  };
}

export async function archiveCommissionRule(deps: CommissionDeps, c: Caller, ruleId: string): Promise<void> {
  if (!isOwner(c) && !isManager(c)) throw forbidden();
  if (!/^[0-9a-f-]{36}$/i.test(ruleId)) throw notFound();
  const rows = await deps.tenant.selectFrom('workforce_commission_rule').selectAll().where('rule_id', '=', uuidToBin(ruleId)).execute();
  if (rows.length === 0) throw notFound();
  if (isManager(c)) {
    const pBin = rows[0]!.professional_id;
    if (!pBin) throw forbidden();
    const proBranches = (await deps.tenant.selectFrom('workforce_professional_branch').select('branch_id').where('professional_id', '=', pBin).execute()).map((b) => binToUuid(b.branch_id));
    if (!proBranches.some((bid) => reachesBranch(c, bid))) throw notFound();
  }
  const now = deps.now?.() ?? new Date();
  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .updateTable('workforce_commission_rule')
      .set({ valid_to: now })
      .where('rule_id', '=', uuidToBin(ruleId))
      .where('valid_to', 'is', null)
      .execute();
    await auditAction(trx, c, {
      action: 'workforce.commission.rule.update',
      target: { type: 'commission_rule', id: ruleId },
      details: { archived: true },
    });
  });
}

export async function quoteCommission(
  tenant: Kysely<WorkforceTenantDb>,
  input: {
    readonly professional_id: string;
    readonly service_id: string;
    readonly at?: string | undefined;
    readonly rule_version_id?: string | undefined;
    readonly settings_version_id?: string | undefined;
    readonly full_price: Money;
    readonly discount: Money;
    readonly payment_fees?: Money | undefined;
    readonly package_session?: { readonly total: Money; readonly sessions: number; readonly index: number } | undefined;
  },
) {
  const pro = await tenant
    .selectFrom('workforce_professional')
    .select(['professional_id', 'business_id'])
    .where('professional_id', '=', uuidToBin(input.professional_id))
    .executeTakeFirst();
  if (!pro) throw notFound();
  const businessId = binToUuid(pro.business_id);
  const at = input.at ? new Date(input.at) : new Date();

  let settingsRow;
  if (input.settings_version_id) {
    settingsRow = await tenant
      .selectFrom('workforce_commission_settings')
      .selectAll()
      .where('version_id', '=', uuidToBin(input.settings_version_id))
      .where('business_id', '=', pro.business_id)
      .executeTakeFirst();
  } else {
    settingsRow = await tenant
      .selectFrom('workforce_commission_settings')
      .selectAll()
      .where('business_id', '=', pro.business_id)
      .where('valid_from', '<=', at)
      .orderBy('valid_from', 'desc')
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
  }

  const effectiveSettings = settingsRow
    ? { version_id: binToUuid(settingsRow.version_id), base: settingsRow.base, deduct_payment_fees: Boolean(Number(settingsRow.deduct_payment_fees)) }
    : { version_id: businessId, base: 'discounted' as const, deduct_payment_fees: false };

  let ruleCandidate: CommissionRuleCandidate | undefined;
  if (input.rule_version_id) {
    const rr = await tenant
      .selectFrom('workforce_commission_rule')
      .selectAll()
      .where('version_id', '=', uuidToBin(input.rule_version_id))
      .where('business_id', '=', pro.business_id)
      .executeTakeFirst();
    if (rr) {
      ruleCandidate = {
        rule_id: binToUuid(rr.rule_id),
        version_id: binToUuid(rr.version_id),
        level: rr.level,
        professional_id: rr.professional_id ? binToUuid(rr.professional_id) : null,
        service_id: rr.service_id ? binToUuid(rr.service_id) : null,
        rate_bps: Number(rr.rate_bps),
        owner_share_bps: rr.owner_share_bps !== null ? Number(rr.owner_share_bps) : null,
        floor_cents: rr.floor_cents !== null ? BigInt(rr.floor_cents) : null,
        cap_cents: rr.cap_cents !== null ? BigInt(rr.cap_cents) : null,
        valid_from: new Date(rr.valid_from),
        valid_to: rr.valid_to ? new Date(rr.valid_to) : null,
      };
    }
  } else {
    const allRules = await tenant.selectFrom('workforce_commission_rule').selectAll().where('business_id', '=', pro.business_id).execute();
    const mapped: CommissionRuleCandidate[] = allRules.map((rr) => ({
      rule_id: binToUuid(rr.rule_id),
      version_id: binToUuid(rr.version_id),
      level: rr.level,
      professional_id: rr.professional_id ? binToUuid(rr.professional_id) : null,
      service_id: rr.service_id ? binToUuid(rr.service_id) : null,
      rate_bps: Number(rr.rate_bps),
      owner_share_bps: rr.owner_share_bps !== null ? Number(rr.owner_share_bps) : null,
      floor_cents: rr.floor_cents !== null ? BigInt(rr.floor_cents) : null,
      cap_cents: rr.cap_cents !== null ? BigInt(rr.cap_cents) : null,
      valid_from: new Date(rr.valid_from),
      valid_to: rr.valid_to ? new Date(rr.valid_to) : null,
    }));
    ruleCandidate = resolveCommissionRule(mapped, { professional_id: input.professional_id, service_id: input.service_id, at });
  }

  if (!ruleCandidate) throw new AppError('workforce.commission_rule_missing', 404);

  const calc = calculateCommission({
    full_price_cents: input.full_price.cents,
    discount_cents: input.discount.cents,
    payment_fees_cents: input.payment_fees ? input.payment_fees.cents : 0n,
    ...(input.package_session
      ? {
          package_session: {
            total_cents: input.package_session.total.cents,
            sessions: input.package_session.sessions,
            index: input.package_session.index,
          },
        }
      : {}),
    settings: { base: effectiveSettings.base, deduct_payment_fees: effectiveSettings.deduct_payment_fees },
    rule: ruleCandidate,
  });

  return {
    base: moneyToJson(money(calc.base_cents, 'BRL')),
    commission: moneyToJson(money(calc.commission_cents, 'BRL')),
    owner_share: moneyToJson(money(calc.owner_share_cents, 'BRL')),
    rule_version_id: ruleCandidate.version_id,
    settings_version_id: effectiveSettings.version_id,
    applied_level: ruleCandidate.level,
    floor_applied: calc.floor_applied,
    cap_applied: calc.cap_applied,
  };
}

function periodRange(period: 'week' | 'month', dateIso?: string): { from: string; to: string; fromUtc: Date; toUtc: Date } {
  const ref = dateIso ?? new Date().toISOString().slice(0, 10);
  const [y, m, d] = ref.split('-').map(Number);
  if (period === 'month') {
    const start = new Date(Date.UTC(y!, m! - 1, 1));
    const end = new Date(Date.UTC(y!, m!, 1));
    return {
      from: start.toISOString().slice(0, 10),
      to: new Date(end.getTime() - 86_400_000).toISOString().slice(0, 10),
      fromUtc: start,
      toUtc: end,
    };
  }
  const base = new Date(Date.UTC(y!, m! - 1, d!));
  const dow = base.getUTCDay() === 0 ? 7 : base.getUTCDay();
  const monday = new Date(base.getTime() - (dow - 1) * 86_400_000);
  const nextMonday = new Date(monday.getTime() + 7 * 86_400_000);
  return {
    from: monday.toISOString().slice(0, 10),
    to: new Date(nextMonday.getTime() - 86_400_000).toISOString().slice(0, 10),
    fromUtc: monday,
    toUtc: nextMonday,
  };
}

async function ledgerFor(
  tenant: Kysely<WorkforceTenantDb>,
  professionalId: string,
  period: 'week' | 'month',
  dateIso?: string,
  branchFilter?: readonly string[] | null,
) {
  const { from, to, fromUtc, toUtc } = periodRange(period, dateIso);
  let q = tenant
    .selectFrom('workforce_commission_entry')
    .selectAll()
    .where('professional_id', '=', uuidToBin(professionalId))
    .where('occurred_at', '>=', fromUtc)
    .where('occurred_at', '<', toUtc)
    .orderBy('occurred_at', 'desc');
  if (branchFilter && branchFilter.length > 0) {
    q = q.where('branch_id', 'in', branchFilter.map(uuidToBin));
  }
  const rows = branchFilter && branchFilter.length === 0 ? [] : await q.execute();

  let est = 0n;
  let conf = 0n;
  for (const r of rows) {
    const amt = centsOf(r.amount_cents);
    if (r.kind === 'reversal' || r.status === 'reversed') {
      if (r.kind === 'reversal') {
        const abs = amt < 0n ? -amt : amt;
        est -= abs;
        conf -= abs;
      }
      continue;
    }
    if (r.status === 'estimated') est += amt;
    if (r.status === 'confirmed') conf += amt;
  }

  return {
    period,
    from,
    to,
    total_estimated: moneyToJson(money(est > 0n ? est : 0n, 'BRL')),
    total_confirmed: moneyToJson(money(conf > 0n ? conf : 0n, 'BRL')),
    entries: rows.map((r) => ({
      entry_id: binToUuid(r.entry_id),
      appointment_id: r.appointment_id ? binToUuid(r.appointment_id) : null,
      kind: r.kind,
      status: r.status,
      amount: moneyToJson(money(centsOf(r.amount_cents), 'BRL')),
      base_amount: r.base_cents !== null ? moneyToJson(money(centsOf(r.base_cents), 'BRL')) : null,
      rate_bps: Number(r.rate_bps),
      reason: r.reason,
      created_at: new Date(r.created_at).toISOString(),
    })),
  };
}

export async function getProfessionalCommissions(
  deps: CommissionDeps,
  c: Caller,
  professionalId: string,
  opts: { readonly period?: 'week' | 'month' | undefined; readonly date?: string | undefined } = {},
) {
  if (!isOwner(c) && !isManager(c) && !c.roles.includes('finance_ops')) throw forbidden();
  const pro = await deps.tenant.selectFrom('workforce_professional').select('professional_id').where('professional_id', '=', uuidToBin(professionalId)).executeTakeFirst();
  if (!pro) throw notFound();
  const branches = (await deps.tenant.selectFrom('workforce_professional_branch').select('branch_id').where('professional_id', '=', pro.professional_id).execute()).map((b) => binToUuid(b.branch_id));
  if (c.branchScope !== null && !branches.some((bid) => reachesBranch(c, bid))) throw notFound();
  return ledgerFor(deps.tenant, professionalId, opts.period ?? 'week', opts.date, isOwner(c) || c.roles.includes('finance_ops') ? null : c.branchScope);
}

/** Exclusivo /v1/pro/commissions: devolve APENAS os lançamentos do próprio profissional autenticado. */
export async function getMyCommissions(
  deps: CommissionDeps,
  c: Caller,
  opts: { readonly period?: 'week' | 'month' | undefined; readonly date?: string | undefined } = {},
) {
  const pid = c.personId ?? (await deps.ports.identity.resolvePersonId?.({ accountId: c.accountId, tenantId: c.tenantId }));
  const candidate = pid ?? c.accountId;
  const pro = await deps.tenant
    .selectFrom('workforce_professional')
    .select('professional_id')
    .where('person_id', '=', uuidToBin(candidate))
    .executeTakeFirst();
  if (!pro) throw notFound();
  return ledgerFor(deps.tenant, binToUuid(pro.professional_id), opts.period ?? 'week', opts.date, null);
}

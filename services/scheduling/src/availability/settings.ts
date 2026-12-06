import type { Kysely } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { auditAction, forbidden, isOwner, publishEvent, type Caller } from '../context.ts';
import type { AnyProfessionalRule, SchedulingTenantDb } from '../db.ts';

export interface SchedulingSettingsView {
  readonly business_id: string;
  readonly version: number;
  readonly slot_grid_min: number;
  readonly min_lead_min: number;
  readonly horizon_days: number;
  readonly consumer_picks_professional: boolean;
  readonly any_professional_rule: AnyProfessionalRule;
  readonly valid_from: string;
}

export const DEFAULT_SETTINGS_VALUES = {
  version: 1,
  slot_grid_min: 15,
  min_lead_min: 120,
  horizon_days: 60,
  consumer_picks_professional: true,
  any_professional_rule: 'least_busy_day' as AnyProfessionalRule,
};

export async function getSchedulingSettings(
  tenant: Kysely<SchedulingTenantDb>,
  businessId: string,
): Promise<SchedulingSettingsView> {
  const row = await tenant
    .selectFrom('scheduling_settings')
    .selectAll()
    .where('business_id', '=', uuidToBin(businessId))
    .orderBy('version', 'desc')
    .executeTakeFirst();

  if (!row) {
    return {
      business_id: businessId,
      ...DEFAULT_SETTINGS_VALUES,
      valid_from: new Date(0).toISOString(),
    };
  }

  return {
    business_id: binToUuid(row.business_id),
    version: Number(row.version),
    slot_grid_min: Number(row.slot_grid_min),
    min_lead_min: Number(row.min_lead_min),
    horizon_days: Number(row.horizon_days),
    consumer_picks_professional: Boolean(Number(row.consumer_picks_professional)),
    any_professional_rule: row.any_professional_rule,
    valid_from: new Date(row.valid_from).toISOString(),
  };
}

export async function updateSchedulingSettings(
  deps: { readonly tenant: Kysely<SchedulingTenantDb>; readonly now?: (() => Date) | undefined },
  c: Caller,
  input: {
    readonly business_id: string;
    readonly slot_grid_min?: number | undefined;
    readonly min_lead_min?: number | undefined;
    readonly horizon_days?: number | undefined;
    readonly consumer_picks_professional?: boolean | undefined;
    readonly any_professional_rule?: AnyProfessionalRule | undefined;
  },
): Promise<SchedulingSettingsView> {
  if (!isOwner(c)) throw forbidden();
  const now = deps.now?.() ?? new Date();
  const bizBin = uuidToBin(input.business_id);

  return deps.tenant.transaction().execute(async (trx) => {
    const latest = await trx
      .selectFrom('scheduling_settings')
      .selectAll()
      .where('business_id', '=', bizBin)
      .orderBy('version', 'desc')
      .executeTakeFirst();

    const nextVersion = latest ? Number(latest.version) + 1 : 1;
    const settingsId = newId();
    const slotGridMin = input.slot_grid_min ?? (latest ? Number(latest.slot_grid_min) : DEFAULT_SETTINGS_VALUES.slot_grid_min);
    const minLeadMin = input.min_lead_min ?? (latest ? Number(latest.min_lead_min) : DEFAULT_SETTINGS_VALUES.min_lead_min);
    const horizonDays = input.horizon_days ?? (latest ? Number(latest.horizon_days) : DEFAULT_SETTINGS_VALUES.horizon_days);
    const consumerPicks =
      input.consumer_picks_professional ??
      (latest ? Boolean(Number(latest.consumer_picks_professional)) : DEFAULT_SETTINGS_VALUES.consumer_picks_professional);
    const anyRule = input.any_professional_rule ?? latest?.any_professional_rule ?? DEFAULT_SETTINGS_VALUES.any_professional_rule;

    await trx
      .insertInto('scheduling_settings')
      .values({
        settings_id: uuidToBin(settingsId),
        business_id: bizBin,
        version: nextVersion,
        slot_grid_min: slotGridMin,
        min_lead_min: minLeadMin,
        horizon_days: horizonDays,
        consumer_picks_professional: consumerPicks,
        any_professional_rule: anyRule,
        valid_from: now,
      })
      .execute();

    await publishEvent(
      trx,
      'scheduling.settings.updated.v1',
      {
        business_id: input.business_id,
        version: nextVersion,
        slot_grid_min: slotGridMin,
        min_lead_min: minLeadMin,
        horizon_days: horizonDays,
        consumer_picks_professional: consumerPicks,
        any_professional_rule: anyRule,
      },
      c,
    );

    await auditAction(trx, c, {
      action: 'scheduling.settings.update',
      target: { type: 'business', id: input.business_id },
      details: {
        version: nextVersion,
        slot_grid_min: slotGridMin,
        min_lead_min: minLeadMin,
        horizon_days: horizonDays,
        consumer_picks_professional: consumerPicks,
      },
    });

    return {
      business_id: input.business_id,
      version: nextVersion,
      slot_grid_min: slotGridMin,
      min_lead_min: minLeadMin,
      horizon_days: horizonDays,
      consumer_picks_professional: consumerPicks,
      any_professional_rule: anyRule,
      valid_from: now.toISOString(),
    };
  });
}

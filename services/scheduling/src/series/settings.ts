import type { Kysely } from 'kysely';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyPort } from '../clients/tenancy.ts';
import { auditAction, notFound, type Caller } from '../context.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { DEFAULT_NO_SHOW_PAUSE_THRESHOLD } from './lifecycle.ts';

/** `SeriesSettings` do contrato series.openapi.yaml. */
export interface SeriesSettingsView {
  readonly business_id: string;
  readonly consumer_create_allowed: boolean;
  readonly no_show_pause_threshold: number;
  readonly updated_at: string | null;
}

export interface SeriesSettingsInput {
  readonly business_id: string;
  readonly consumer_create_allowed?: boolean | undefined;
  readonly no_show_pause_threshold?: number | undefined;
}

export interface SeriesSettingsDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly tenancy: Pick<TenancyPort, 'getBusinessesSummary'>;
  readonly now?: (() => Date) | undefined;
}

type Row = Pick<SchedulingTenantDb['scheduling_series_settings'], 'consumer_create_allowed' | 'no_show_pause_threshold' | 'updated_at'>;

/** Sem linha, valem os padrões do data-model: consumidor cria séries e a pausa vem depois de 2 faltas. */
function viewOf(businessId: string, row: Row | undefined): SeriesSettingsView {
  return {
    business_id: businessId,
    consumer_create_allowed: row ? Boolean(Number(row.consumer_create_allowed)) : true,
    no_show_pause_threshold: row ? Number(row.no_show_pause_threshold) : DEFAULT_NO_SHOW_PAUSE_THRESHOLD,
    updated_at: row ? new Date(row.updated_at).toISOString() : null,
  };
}

async function assertOwnBusiness(deps: SeriesSettingsDeps, tenantId: string, businessId: string): Promise<void> {
  const own = await deps.tenancy.getBusinessesSummary({ tenantId });
  if (!own.some((b) => b.business_id === businessId)) throw notFound();
}

/** Configuração de séries do negócio (T047; REQ-SER-002, REQ-SER-043). */
export async function getSeriesSettings(deps: SeriesSettingsDeps, tenantId: string, businessId: string): Promise<SeriesSettingsView> {
  await assertOwnBusiness(deps, tenantId, businessId);
  const row = await deps.tenant.selectFrom('scheduling_series_settings').selectAll().where('business_id', '=', uuidToBin(businessId)).executeTakeFirst();
  return viewOf(businessId, row);
}

/** Só o Proprietário altera (`scheduling.series.configure`); campo ausente mantém o valor atual. */
export async function updateSeriesSettings(deps: SeriesSettingsDeps, c: Caller, input: SeriesSettingsInput): Promise<SeriesSettingsView> {
  await assertOwnBusiness(deps, c.tenantId, input.business_id);
  const now = deps.now?.() ?? new Date();
  const businessId = uuidToBin(input.business_id);
  const change = {
    ...(input.consumer_create_allowed === undefined ? {} : { consumer_create_allowed: input.consumer_create_allowed }),
    ...(input.no_show_pause_threshold === undefined ? {} : { no_show_pause_threshold: input.no_show_pause_threshold }),
    updated_by: uuidToBin(c.accountId),
    updated_at: now,
  };
  return deps.tenant.transaction().execute(async (trx) => {
    const defaults = viewOf(input.business_id, undefined);
    await trx
      .insertInto('scheduling_series_settings')
      .values({
        business_id: businessId,
        consumer_create_allowed: defaults.consumer_create_allowed,
        no_show_pause_threshold: defaults.no_show_pause_threshold,
        ...change,
      })
      .onDuplicateKeyUpdate(change)
      .execute();
    const row = await trx.selectFrom('scheduling_series_settings').selectAll().where('business_id', '=', businessId).executeTakeFirstOrThrow();
    const view = viewOf(input.business_id, row);
    await auditAction(trx, c, {
      action: 'scheduling.series.configure',
      target: { type: 'business', id: input.business_id },
      details: { consumer_create_allowed: view.consumer_create_allowed, no_show_pause_threshold: view.no_show_pause_threshold },
    });
    return view;
  });
}

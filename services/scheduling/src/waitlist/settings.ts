import type { Kysely } from 'kysely';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyPort } from '../clients/tenancy.ts';
import { auditAction, notFound, type Caller } from '../context.ts';
import type { SchedulingTenantDb } from '../db.ts';

/** `WaitlistSettings` do contrato waitlist-idle.openapi.yaml. */
export interface WaitlistSettingsView {
  readonly business_id: string;
  readonly auto_offer_enabled: boolean;
}

export interface WaitlistSettingsDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly tenancy: Pick<TenancyPort, 'getBusinessesSummary'>;
  readonly now?: (() => Date) | undefined;
}

async function assertOwnBusiness(deps: WaitlistSettingsDeps, tenantId: string, businessId: string): Promise<void> {
  const own = await deps.tenancy.getBusinessesSummary({ tenantId });
  if (!own.some((b) => b.business_id === businessId)) throw notFound();
}

/** Oferta automática à fila (US3, cenário 3): ligada enquanto o Proprietário não a desligar. */
export async function autoOfferEnabled(tenant: Kysely<SchedulingTenantDb>, businessId: string): Promise<boolean> {
  const row = await tenant.selectFrom('scheduling_waitlist_settings').select('auto_offer_enabled').where('business_id', '=', uuidToBin(businessId)).executeTakeFirst();
  return row ? Boolean(Number(row.auto_offer_enabled)) : true;
}

export async function getWaitlistSettings(deps: WaitlistSettingsDeps, tenantId: string, businessId: string): Promise<WaitlistSettingsView> {
  await assertOwnBusiness(deps, tenantId, businessId);
  return { business_id: businessId, auto_offer_enabled: await autoOfferEnabled(deps.tenant, businessId) };
}

/** Só o Proprietário altera (`scheduling.waitlist.settings`). */
export async function setWaitlistSettings(deps: WaitlistSettingsDeps, c: Caller, input: WaitlistSettingsView): Promise<WaitlistSettingsView> {
  await assertOwnBusiness(deps, c.tenantId, input.business_id);
  const change = { auto_offer_enabled: input.auto_offer_enabled, updated_by: uuidToBin(c.accountId), updated_at: deps.now?.() ?? new Date() };
  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .insertInto('scheduling_waitlist_settings')
      .values({ business_id: uuidToBin(input.business_id), ...change })
      .onDuplicateKeyUpdate(change)
      .execute();
    await auditAction(trx, c, {
      action: 'scheduling.waitlist.settings',
      target: { type: 'business', id: input.business_id },
      details: { auto_offer_enabled: input.auto_offer_enabled },
    });
  });
  return input;
}

import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Selectable } from 'kysely';
import type { BusinessView, NotificationPorts } from './clients/ports.ts';
import type { NotificationTenantDb } from './db.ts';
import type { TenantNotificationSettings } from './settings.ts';

export type AppointmentRef = Selectable<NotificationTenantDb['notification_appointment_ref']>;

export const findAppointmentRef = (db: Kysely<NotificationTenantDb>, appointmentId: string): Promise<AppointmentRef | undefined> =>
  db.selectFrom('notification_appointment_ref').selectAll().where('appointment_id', '=', uuidToBin(appointmentId)).executeTakeFirst();

/** O bastante para achar nomes e fuso; a vaga ofertada ainda não tem agendamento nem fuso próprio. */
export type PlaceRef = Pick<AppointmentRef, 'business_id' | 'branch_id' | 'item_kind' | 'item_id' | 'start_at'> & { readonly timezone?: string | undefined };

export interface VisiblePlace {
  readonly business: BusinessView | undefined;
  readonly branch: BusinessView['branches'][number] | undefined;
  readonly timezone: string;
  /** Negócio de saúde: nem o serviço nem o preço aparecem. */
  readonly health: boolean;
  readonly discreet: boolean;
  /** `null` quando o serviço é discreto ou de saúde, ou não existe mais (REQ-NOT-033). */
  readonly itemName: string | null;
}

/** Nomes que podem aparecer num aviso ou no link sem login, lidos na hora dos outros domínios. */
export async function visiblePlace(ports: NotificationPorts, settings: TenantNotificationSettings, tenantId: string, ref: PlaceRef | undefined): Promise<VisiblePlace> {
  const businesses = await ports.businesses(tenantId);
  const business = ref ? businesses.find((b) => b.business_id === binToUuid(ref.business_id)) : businesses.length === 1 ? businesses[0] : undefined;
  const branch = ref ? business?.branches.find((b) => b.branch_id === binToUuid(ref.branch_id)) : business?.branches[0];
  // Sem saber se algum negócio do tenant é de saúde, vale a regra mais restrita.
  const health = business ? business.health_restrictions : businesses.some((b) => b.health_restrictions);
  const itemId = ref ? binToUuid(ref.item_id) : undefined;
  const discreet = health || (itemId !== undefined && settings.discreetServiceIds.includes(itemId));
  const itemName = ref && itemId && !discreet ? await ports.itemName({ tenantId, branchId: binToUuid(ref.branch_id), itemKind: ref.item_kind, itemId, at: ref.start_at }) : null;
  return { business, branch, timezone: ref?.timezone ?? branch?.timezone ?? 'America/Sao_Paulo', health, discreet, itemName };
}

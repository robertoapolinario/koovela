import { findAppointmentRef, visiblePlace } from '../appointment-view.ts';
import type { NotificationPorts } from '../clients/ports.ts';
import type { DescribeAppointment } from '../http/manage-link.ts';
import { loadSettings } from '../settings.ts';
import type { NotificationSpaces } from '../tenant-db.ts';

/** Dados do agendamento para quem abriu o link; `null` se nenhum evento dele chegou ainda. */
export function describeAppointment(spaces: NotificationSpaces, ports: () => NotificationPorts): DescribeAppointment {
  return async (link) => {
    const db = spaces.tenant(link.tenantId);
    const ref = await findAppointmentRef(db, link.appointmentId);
    if (!ref) return null;
    const place = await visiblePlace(ports(), await loadSettings(db), link.tenantId, ref);
    const nowMs = Date.now();
    const canCancel = ['RASCUNHO', 'PENDENTE_PAGAMENTO', 'CONFIRMADO'].includes(ref.state);
    const canReschedule = ref.state === 'CONFIRMADO' && ref.start_at.getTime() > nowMs;
    return {
      business_name: place.business?.name ?? null,
      branch_name: place.branch?.name ?? null,
      service_name: place.itemName,
      starts_at: ref.start_at.toISOString(),
      timezone: place.timezone,
      state: ref.state,
      can_reschedule: canReschedule,
      can_cancel: canCancel,
    };
  };
}

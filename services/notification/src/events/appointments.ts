import type { Transaction } from 'kysely';
import { newId, type Envelope, type Topology } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { z } from 'zod';
import type { NotificationTenantDb } from '../db.ts';
import { queueMessage, type MessageContext } from '../messages/messages.ts';
import { computeReminderDueDates } from '../reminders/schedule.ts';
import { loadSettings } from '../settings.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { applyOnce } from './once.ts';

export const SCHEDULING_EXCHANGE = 'scheduling.events';
const CONSUMER = 'notification.appointments';

export const appointmentsTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: CONSUMER,
  bindings: ['confirmed', 'rescheduled', 'cancelled_by_consumer', 'cancelled_by_business', 'professional_changed', 'checked_in', 'completed', 'no_show', 'no_show_reverted', 'expired'].map(
    (e) => `scheduling.appointment.${e}.v1`,
  ),
  dlq: `${CONSUMER}.dlq`,
};

/** Só os campos usados aqui (contrato `appointment-events.asyncapi.yaml`). */
const eventData = z.object({
  appointment_id: z.uuid(),
  business_id: z.uuid(),
  branch_id: z.uuid(),
  consumer_id: z.uuid(),
  item_kind: z.string().min(1),
  item_id: z.uuid(),
  to_state: z.string().min(1),
  start_at: z.coerce.date(),
  timezone: z.string().min(1),
  origin: z.string().nullish(),
  rescheduled_from_id: z.uuid().nullish(),
  recorded_offline: z.boolean().nullish(),
  reason_code: z.string().nullish(),
});
type AppointmentEvent = z.infer<typeof eventData>;

/**
 * Motivos que a 013 grava quando uma mudança da série mexe em várias ocorrências de uma vez. O consumidor
 * recebe um aviso só, o da série (REQ-SER-043), e não um por ocorrência.
 */
export const SERIES_WIDE_REASONS: ReadonlySet<string> = new Set([
  'Pausa da série',
  'Mudança da série',
  'Série encerrada sem custo após aviso de mudança de preço ou política',
]);

type Trx = Transaction<NotificationTenantDb>;

/** Aplica um evento de agendamento uma vez só. Devolve o aviso a enviar depois do commit, se houver. */
export async function applyAppointmentEvent(spaces: NotificationSpaces, env: Envelope, now: Date = new Date()): Promise<string | null> {
  if (!env.tenant_id) return null;
  const e = eventData.parse(env.data);
  return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, async (trx) => {
    if (!(await recordAppointment(trx, e, new Date(env.occurred_at)))) return null;

    if (e.to_state !== 'CONFIRMADO') {
      await trx.updateTable('notification_scheduled_reminder').set({ state: 'cancelled' }).where('appointment_id', '=', uuidToBin(e.appointment_id)).where('state', '=', 'pending').execute();
      // Quem está em atendimento ou já foi atendido não confirma presença nem remarca pelo link.
      await trx.updateTable('notification_manage_link').set({ revoked_at: now }).where('appointment_id', '=', uuidToBin(e.appointment_id)).where('revoked_at', 'is', null).execute();
    } else if (env.event_type === 'scheduling.appointment.confirmed.v1') {
      await scheduleReminders(trx, e, now);
    }

    const notice = noticeOf(env.event_type, e, now);
    if (!notice) return null;
    return queueMessage(trx, {
      key: `${env.event_id}:${e.consumer_id}`,
      typeCode: notice.typeCode,
      consumerId: e.consumer_id,
      appointmentId: e.appointment_id,
      context: notice.context,
    });
  });
}

/** Guarda o estado mais novo do agendamento. `false` se já havia um evento mais recente (entrega fora de ordem). */
async function recordAppointment(trx: Trx, e: AppointmentEvent, occurredAt: Date): Promise<boolean> {
  const id = uuidToBin(e.appointment_id);
  const values = {
    consumer_id: uuidToBin(e.consumer_id),
    business_id: uuidToBin(e.business_id),
    branch_id: uuidToBin(e.branch_id),
    item_kind: e.item_kind,
    item_id: uuidToBin(e.item_id),
    start_at: e.start_at,
    timezone: e.timezone,
    state: e.to_state,
    last_event_at: occurredAt,
  };
  const inserted = await trx.insertInto('notification_appointment_ref').ignore().values({ appointment_id: id, ...values }).executeTakeFirst();
  if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) > 0) return true;
  const updated = await trx.updateTable('notification_appointment_ref').set(values).where('appointment_id', '=', id).where('last_event_at', '<=', occurredAt).executeTakeFirst();
  return updated.numUpdatedRows > 0n;
}

async function scheduleReminders(trx: Trx, e: AppointmentEvent, now: Date): Promise<void> {
  const { reminders } = await loadSettings(trx);
  const due = computeReminderDueDates(e.start_at, now, reminders, e.timezone);
  if (due.length === 0) return;
  await trx
    .insertInto('notification_scheduled_reminder')
    .ignore()
    .values(due.map((d) => ({ id: uuidToBin(newId()), appointment_id: uuidToBin(e.appointment_id), consumer_id: uuidToBin(e.consumer_id), index: d.index, due_at: d.dueAt })))
    .execute();
}

function noticeOf(eventType: string, e: AppointmentEvent, now: Date): { typeCode: string; context: MessageContext } | null {
  if (e.reason_code && SERIES_WIDE_REASONS.has(e.reason_code)) return null;
  switch (eventType) {
    case 'scheduling.appointment.confirmed.v1':
      // Registro feito depois do atendimento não tem o que confirmar.
      if (e.recorded_offline || e.start_at <= now) return null;
      if (e.rescheduled_from_id) return { typeCode: 'appointment_rescheduled', context: { valid_states: ['CONFIRMADO'] } };
      // A série já avisa que foi criada; as ocorrências só têm lembrete.
      if (e.origin === 'series') return null;
      return { typeCode: 'appointment_confirmed', context: { valid_states: ['CONFIRMADO'] } };
    case 'scheduling.appointment.professional_changed.v1':
      return { typeCode: 'appointment_professional_changed', context: { valid_states: ['CONFIRMADO'] } };
    case 'scheduling.appointment.cancelled_by_consumer.v1':
    case 'scheduling.appointment.cancelled_by_business.v1':
      return { typeCode: 'appointment_cancelled', context: { valid_states: ['CANCELADO_USUARIO', 'CANCELADO_ESTABELECIMENTO'] } };
    default:
      // `rescheduled` fala do horário antigo: quem avisa é o `confirmed` do agendamento novo.
      return null;
  }
}

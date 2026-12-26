import { setTimeout as wait } from 'node:timers/promises';
import type { Transaction } from 'kysely';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { z } from 'zod';
import type { NotificationTenantDb } from '../db.ts';
import { queueMessage, type MessageContext } from '../messages/messages.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { SCHEDULING_EXCHANGE } from './appointments.ts';
import { applyOnce } from './once.ts';

const CONSUMER = 'notification.series';

/** Aviso de cada evento de série (spec 013, T045; contrato `series-events.asyncapi.yaml`). */
export const SERIES_NOTICES: Readonly<Record<string, string>> = {
  'scheduling.series.created.v1': 'series_created',
  'scheduling.series.rule_changed.v1': 'series_rule_changed',
  'scheduling.series.paused.v1': 'series_paused',
  'scheduling.series.resumed.v1': 'series_resumed',
  'scheduling.series.paused_for_no_shows.v1': 'series_paused_for_no_shows',
  'scheduling.series.awaiting_payment.v1': 'series_awaiting_payment',
  'scheduling.series.ended.v1': 'series_ended',
  'scheduling.series.professional_transferred.v1': 'series_professional_transferred',
  'scheduling.series.price_change_notice.v1': 'series_price_change_notice',
  'scheduling.series_occurrence.in_conflict.v1': 'series_occurrence_in_conflict',
  'scheduling.series_occurrence.skipped.v1': 'series_occurrence_skipped',
  'scheduling.series_occurrence.deposit_declined.v1': 'series_deposit_declined',
};

export const seriesTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: CONSUMER,
  bindings: Object.keys(SERIES_NOTICES),
  dlq: `${CONSUMER}.dlq`,
};

const eventData = z.object({
  series_id: z.uuid(),
  consumer_id: z.uuid().nullish(),
  appointment_id: z.uuid().nullish(),
  planned_start: z.coerce.date().nullish(),
  reason: z.string().nullish(),
  previous_price_cents: z.number().int().nullish(),
  new_price_cents: z.number().int().nullish(),
  new_terms_from: z.coerce.date().nullish(),
});
type SeriesEvent = z.infer<typeof eventData>;

/** Ocorrências puladas porque a série inteira parou: o aviso da pausa já diz que os horários foram liberados. */
const PAUSE_REASONS = new Set(['pause', 'no_show_pause']);

type Trx = Transaction<NotificationTenantDb>;

/** O dono da série veio num evento anterior que ainda não foi gravado. */
export class SeriesOwnerUnknownError extends Error {
  constructor(seriesId: string) {
    super(`série sem consumidor conhecido: ${seriesId}`);
    this.name = 'SeriesOwnerUnknownError';
  }
}

/** Aplica um evento de série uma vez só. Devolve o aviso a enviar depois do commit, se houver. */
export async function applySeriesEvent(spaces: NotificationSpaces, env: Envelope): Promise<string | null> {
  const typeCode = SERIES_NOTICES[env.event_type];
  if (!env.tenant_id || !typeCode) return null;
  const e = eventData.parse(env.data);
  try {
    return await applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, async (trx) => {
      if (e.consumer_id) await trx.insertInto('notification_series_ref').ignore().values({ series_id: uuidToBin(e.series_id), consumer_id: uuidToBin(e.consumer_id) }).execute();
      if (e.reason && PAUSE_REASONS.has(e.reason)) return null;
      const consumerId = e.consumer_id ?? (await ownerOf(trx, e));
      return queueMessage(trx, { key: `${env.event_id}:${consumerId}`, typeCode, consumerId, context: contextOf(e) });
    });
  } catch (err) {
    // A nova tentativa é imediata; a espera dá tempo de o evento de criação da série ser gravado. Se o dono
    // continuar desconhecido, o evento fica na fila morta, à vista, em vez de o aviso sumir (SC-004 da 013).
    if (err instanceof SeriesOwnerUnknownError) await wait(1000);
    throw err;
  }
}

/** Os eventos de ocorrência só trazem a série e, às vezes, o agendamento. */
async function ownerOf(trx: Trx, e: SeriesEvent): Promise<string> {
  const series = await trx.selectFrom('notification_series_ref').select('consumer_id').where('series_id', '=', uuidToBin(e.series_id)).executeTakeFirst();
  if (series) return binToUuid(series.consumer_id);
  const appointment = e.appointment_id
    ? await trx.selectFrom('notification_appointment_ref').select('consumer_id').where('appointment_id', '=', uuidToBin(e.appointment_id)).executeTakeFirst()
    : undefined;
  if (!appointment) throw new SeriesOwnerUnknownError(e.series_id);
  return binToUuid(appointment.consumer_id);
}

function contextOf(e: SeriesEvent): MessageContext {
  const at = e.planned_start ?? e.new_terms_from;
  return {
    ...(at ? { at: at.toISOString() } : {}),
    ...(typeof e.previous_price_cents === 'number' ? { previous_price_cents: String(e.previous_price_cents) } : {}),
    ...(typeof e.new_price_cents === 'number' ? { new_price_cents: String(e.new_price_cents) } : {}),
  };
}

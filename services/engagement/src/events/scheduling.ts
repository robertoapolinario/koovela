import type { Transaction } from 'kysely';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { DomainModule } from '@koovela/platform-runtime';
import { z } from 'zod';
import type { EngagementTenantDb } from '../db.ts';
import type { EngagementPorts } from '../clients/ports.ts';
import { maybeRequestConsentOnConfirmed } from '../care-notes/consent/consent.ts';
import { recordCompleted } from '../metrics.ts';
import type { Enabled } from '../release-flag.ts';
import { scheduleRequest } from '../reviews/submit/requests.ts';
import { COMPLETED } from '../reviews/rules.ts';
import type { EngagementSpaces } from '../tenant-db.ts';
import { applyOnce } from './once.ts';

const CONSUMER = 'engagement.appointments';

const APPOINTMENT_EVENTS = ['confirmed', 'rescheduled', 'cancelled_by_consumer', 'cancelled_by_business', 'professional_changed', 'checked_in', 'completed', 'no_show', 'no_show_reverted', 'expired'];
const SERIES_EVENTS = ['scheduling.series_occurrence.materialized.v1', 'scheduling.series_occurrence.alternative_chosen.v1'];

/** Uma fila só: a ligação com a série chega antes da conclusão, na mesma ordem em que a agenda publicou. */
export const schedulingTopology: Topology = {
  exchange: 'scheduling.events',
  queue: CONSUMER,
  bindings: [...APPOINTMENT_EVENTS.map((e) => `scheduling.appointment.${e}.v1`), ...SERIES_EVENTS],
  dlq: `${CONSUMER}.dlq`,
};

/** Só os campos usados aqui (contrato `appointment-events.asyncapi.yaml`). */
const appointmentData = z.object({
  appointment_id: z.uuid(),
  business_id: z.uuid(),
  branch_id: z.uuid(),
  consumer_id: z.uuid(),
  item_id: z.uuid(),
  professional_id: z.uuid().nullish(),
  to_state: z.string().min(1),
  start_at: z.coerce.date(),
  timezone: z.string().min(1),
  origin: z.string().max(16).nullish(),
});
type AppointmentEvent = z.infer<typeof appointmentData>;

const occurrenceData = z.object({ series_id: z.uuid(), appointment_id: z.uuid().nullish() });

type Trx = Transaction<EngagementTenantDb>;

export interface CareConsentHook {
  readonly careNotesEnabled: Enabled;
  readonly carePorts: () => EngagementPorts;
}

/** Aplica um evento da agenda uma vez só. `false` se ele já tinha sido aplicado ou não tem tenant. */
export async function applySchedulingEvent(spaces: EngagementSpaces, env: Envelope, care?: CareConsentHook): Promise<boolean> {
  const tenantId = env.tenant_id;
  if (!tenantId) return false;
  const event = { tenantId, consumer: CONSUMER, eventId: env.event_id };

  if (SERIES_EVENTS.includes(env.event_type)) {
    const e = occurrenceData.parse(env.data);
    return applyOnce(spaces, event, async (trx) => {
      if (!e.appointment_id) return;
      await trx.insertInto('engagement_series_occurrence').ignore().values({ appointment_id: uuidToBin(e.appointment_id), series_id: uuidToBin(e.series_id) }).execute();
    });
  }

  const e = appointmentData.parse(env.data);
  // Fora da transação do tenant (outro schema), mas repetível: se a transação falhar, o evento volta e regrava igual.
  await spaces.global.insertInto('engagement_appointment_tenant').ignore().values({ appointment_id: uuidToBin(e.appointment_id), tenant_id: uuidToBin(tenantId) }).execute();
  const occurredAt = new Date(env.occurred_at);
  const applied = await applyOnce(spaces, event, async (trx) => {
    if (!(await recordAppointment(trx, e, occurredAt))) return;
    if (e.to_state !== COMPLETED) return;
    await scheduleRequest(trx, { appointmentId: e.appointment_id, consumerId: e.consumer_id, completedAt: occurredAt });
    recordCompleted();
  });
  if (applied && e.to_state === 'CONFIRMADO' && care) {
    await maybeRequestConsentOnConfirmed(
      spaces,
      { tenantId, businessId: e.business_id, consumerId: e.consumer_id, now: occurredAt },
      { enabled: care.careNotesEnabled, ports: care.carePorts() },
    );
  }
  return applied;
}

/** Guarda o estado mais novo do agendamento. `false` se já havia um evento mais recente (entrega fora de ordem). */
async function recordAppointment(trx: Trx, e: AppointmentEvent, occurredAt: Date): Promise<boolean> {
  const id = uuidToBin(e.appointment_id);
  const values = {
    consumer_id: uuidToBin(e.consumer_id),
    business_id: uuidToBin(e.business_id),
    branch_id: uuidToBin(e.branch_id),
    item_id: uuidToBin(e.item_id),
    professional_id: e.professional_id ? uuidToBin(e.professional_id) : null,
    start_at: e.start_at,
    timezone: e.timezone,
    state: e.to_state,
    completed_at: e.to_state === COMPLETED ? occurredAt : null,
    last_event_at: occurredAt,
    origin: e.origin ?? null,
  };
  const inserted = await trx.insertInto('engagement_appointment_ref').ignore().values({ appointment_id: id, ...values }).executeTakeFirst();
  if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) > 0) return true;
  const updated = await trx.updateTable('engagement_appointment_ref').set(values).where('appointment_id', '=', id).where('last_event_at', '<=', occurredAt).executeTakeFirst();
  return updated.numUpdatedRows > 0n;
}

type Consumer = NonNullable<DomainModule['consumers']>[number];

export const schedulingConsumer = (
  spaces: () => EngagementSpaces,
  care?: { readonly careNotesEnabled: () => Promise<Enabled>; readonly carePorts: () => EngagementPorts },
): Consumer => ({
  topology: schedulingTopology,
  handle: async (_db, env) => applySchedulingEvent(spaces(), env, care ? { careNotesEnabled: await care.careNotesEnabled(), carePorts: care.carePorts } : undefined),
});

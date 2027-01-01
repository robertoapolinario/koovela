import { createHash } from 'node:crypto';
import { createLogger } from '@koovela/platform-logger';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { DomainModule } from '@koovela/platform-runtime';
import { uuidToBin } from '@koovela/platform-tenancy';
import { z } from 'zod';
import { fromJson } from '../db.ts';
import { DeviceStore } from '../devices/devices.ts';
import type { DeliverDeps } from '../dispatch/deliver-types.ts';
import { dispatchStaffNotification, type StaffMemberTarget, type StaffNotificationKind, type StaffTransport } from '../dispatch/staff.ts';
import { InboxStore } from '../inbox/inbox.ts';
import { SCHEDULING_EXCHANGE } from './appointments.ts';

const log = createLogger({ service: 'notification', level: 'info' });
const CONSUMER = 'notification.staff.appointments';
export const STAFF_PREFS_GROUP = 'staff_ops';

/**
 * Consumidor dedicado de avisos à equipe (spec 011, REQ-NOT-050/051/043, T042–T045).
 * Fila e DLQ próprias: falha no aviso à equipe nunca atrasa nem bloqueia o aviso ao consumidor.
 */
export const staffAppointmentsTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: CONSUMER,
  bindings: [
    'scheduling.appointment.confirmed.v1',
    'scheduling.appointment.rescheduled.v1',
    'scheduling.appointment.cancelled_by_consumer.v1',
    'scheduling.appointment.cancelled_by_business.v1',
    'scheduling.appointment.professional_changed.v1',
  ],
  dlq: `${CONSUMER}.dlq`,
};

const eventData = z.object({
  appointment_id: z.uuid(),
  business_id: z.uuid(),
  branch_id: z.uuid(),
  professional_id: z.uuid().nullish(),
  start_at: z.coerce.date(),
  timezone: z.string().min(1),
  rescheduled_from_id: z.uuid().nullish(),
});

export interface StaffNotificationPrefs {
  readonly new_booking_push: boolean;
  readonly changes_push: boolean;
  readonly attendance_push: boolean;
  readonly security_alerts: true;
}

export const DEFAULT_STAFF_PREFS: StaffNotificationPrefs = {
  new_booking_push: true,
  changes_push: true,
  attendance_push: true,
  security_alerts: true,
};

/** Converte as preferências persistidas (K05/KD5) nos tipos silenciados; segurança nunca é silenciada. */
export function mutedKindsFromPrefs(prefs: Partial<StaffNotificationPrefs>): StaffNotificationKind[] {
  const muted: StaffNotificationKind[] = [];
  if (prefs.new_booking_push === false) muted.push('appointment.created');
  if (prefs.changes_push === false) {
    muted.push('appointment.cancelled', 'appointment.rescheduled', 'appointment.professional_changed');
  }
  if (prefs.attendance_push === false) muted.push('appointment.attendance_confirmed');
  return muted;
}

function deterministicInboxId(eventId: string, personId: string): string {
  const hex = createHash('sha256').update(`staff-inbox:${eventId}:${personId}`).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function kindAndCopyOf(eventType: string, rescheduledFromId?: string | null): { kind: StaffNotificationKind; title: string; body: string } | null {
  switch (eventType) {
    case 'scheduling.appointment.confirmed.v1':
      if (rescheduledFromId) {
        return { kind: 'appointment.rescheduled', title: 'Agendamento remarcado', body: 'Um atendimento da sua agenda foi remarcado.' };
      }
      return { kind: 'appointment.created', title: 'Novo agendamento', body: 'Novo atendimento confirmado na sua agenda.' };
    case 'scheduling.appointment.rescheduled.v1':
      return { kind: 'appointment.rescheduled', title: 'Agendamento remarcado', body: 'Um atendimento da sua agenda foi remarcado.' };
    case 'scheduling.appointment.cancelled_by_consumer.v1':
    case 'scheduling.appointment.cancelled_by_business.v1':
      return { kind: 'appointment.cancelled', title: 'Agendamento cancelado', body: 'Um atendimento da sua agenda foi cancelado.' };
    case 'scheduling.appointment.professional_changed.v1':
      return { kind: 'appointment.professional_changed', title: 'Troca de profissional', body: 'O profissional de um atendimento foi alterado.' };
    default:
      return null;
  }
}

export interface StaffEventResult {
  readonly pushSentTo: string[];
  readonly sseBroadcasted: boolean;
  readonly duplicate: boolean;
}

/**
 * Despacha um evento de agendamento para a equipe da filial + profissional designado:
 * - Exige `deps.staff` (falha explícita se ausente, nunca pula em silêncio).
 * - Deduplica por `(consumer, event_id)` em `notification_inbox`.
 * - Persiste cada aviso na central `notification_inbox_item` (lida por `P28`, `/pro` e SSE entre `workers` e `core`).
 * - Envia push real via `deps.senders.push` quando o provedor e o destino ativo existirem e não estiverem silenciados.
 */
export async function applyStaffAppointmentEvent(deps: DeliverDeps, env: Envelope): Promise<StaffEventResult> {
  if (!deps.staff) throw new Error('contatos da equipe não configurados');
  if (!env.tenant_id) return { pushSentTo: [], sseBroadcasted: false, duplicate: false };
  const mapped = kindAndCopyOf(env.event_type, (env.data as Record<string, unknown> | undefined)?.rescheduled_from_id as string | null | undefined);
  if (!mapped) return { pushSentTo: [], sseBroadcasted: false, duplicate: false };

  const e = eventData.parse(env.data);
  const tdb = deps.spaces.tenant(env.tenant_id);

  // Deduplicação idempotente antes de chamar push/equipe
  const claimed = await tdb
    .insertInto('notification_inbox')
    .ignore()
    .values({ consumer: CONSUMER, event_id: env.event_id })
    .executeTakeFirst();
  if (Number(claimed.numInsertedOrUpdatedRows ?? 0n) === 0) {
    return { pushSentTo: [], sseBroadcasted: false, duplicate: true };
  }

  const contacts = await deps.staff.recipients({
    tenantId: env.tenant_id,
    branchId: e.branch_id,
    professionalId: e.professional_id ?? null,
  });

  if (contacts.length === 0) {
    return { pushSentTo: [], sseBroadcasted: false, duplicate: false };
  }

  const personBins = contacts.map((c) => uuidToBin(c.person_id));
  const [prefRows, destRows] = await Promise.all([
    deps.spaces.global
      .selectFrom('notification_preference')
      .select(['consumer_id', 'channels'])
      .where('group', '=', STAFF_PREFS_GROUP)
      .where('consumer_id', 'in', personBins)
      .execute(),
    deps.spaces.global
      .selectFrom('notification_destination')
      .select(['consumer_id', 'token_or_endpoint'])
      .where('channel', '=', 'push')
      .where('state', '=', 'active')
      .where('consumer_id', 'in', personBins)
      .execute(),
  ]);

  const mutedByPerson = new Map<string, StaffNotificationKind[]>();
  for (const r of prefRows) {
    const pid = r.consumer_id.toString('hex');
    const raw = fromJson<unknown>(r.channels);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      mutedByPerson.set(pid, mutedKindsFromPrefs(raw as Partial<StaffNotificationPrefs>));
    }
  }

  const tokensByPerson = new Map<string, string[]>();
  for (const d of destRows) {
    const pid = d.consumer_id.toString('hex');
    tokensByPerson.set(pid, [...(tokensByPerson.get(pid) ?? []), d.token_or_endpoint]);
  }

  const targets: StaffMemberTarget[] = contacts.map((c) => {
    const hex = uuidToBin(c.person_id).toString('hex');
    const [token, ...otherTokens] = tokensByPerson.get(hex) ?? [];
    const muted = mutedByPerson.get(hex);
    return {
      userId: c.person_id,
      role: c.role === 'manager' ? 'manager' : c.role === 'owner' ? 'owner' : 'professional',
      ...(token ? { pushToken: token, otherPushTokens: otherTokens } : {}),
      ...(muted && muted.length > 0 ? { mutedKinds: muted } : {}),
    };
  });

  const inbox = new InboxStore(deps.spaces.global);
  const devices = new DeviceStore(deps.spaces.global);
  const tenantId = env.tenant_id;
  const transport: StaffTransport = {
    async sendPush(_userId, token, payload) {
      if (!deps.senders.push) {
        throw new Error('provedor de push não configurado para aviso à equipe');
      }
      // O aparelho de uma pessoa não pode calar o das outras, e o aviso já está na central.
      try {
        const r = await deps.senders.push.send({ token, title: payload.title, body: payload.body, data: { kind: mapped.kind, appointment_id: e.appointment_id } });
        if (r.errorCode === 'DeviceNotRegistered') await devices.suspend('push', token, 'invalid_token');
      } catch (err) {
        log.warn({ reason: (err as { code?: string }).code ?? (err as Error).name, tenant_id: tenantId, event_id: env.event_id }, 'push à equipe não saiu');
      }
    },
    async publishSse(_tid, _branchId, event) {
      for (const c of contacts) {
        await inbox.add({
          id: deterministicInboxId(env.event_id, c.person_id),
          consumerId: c.person_id,
          tenantId,
          typeCode: event.kind,
          title: event.title,
          body: event.body,
        });
      }
    },
  };

  const result = await dispatchStaffNotification(
    {
      tenantId,
      branchId: e.branch_id,
      appointmentId: e.appointment_id,
      kind: mapped.kind,
      title: mapped.title,
      body: mapped.body,
      targets,
    },
    transport,
    deps.now,
  );

  return {
    pushSentTo: result.pushSentTo,
    sseBroadcasted: result.sseBroadcasted,
    duplicate: false,
  };
}

type Consumer = NonNullable<DomainModule['consumers']>[number];

export function staffAppointmentsConsumer(deps: () => DeliverDeps): Consumer {
  return {
    topology: staffAppointmentsTopology,
    async handle(_db, env) {
      const r = await applyStaffAppointmentEvent(deps(), env);
      if (r.duplicate) return 'duplicate';
      return r.sseBroadcasted ? 'dispatched' : 'ignored';
    },
  };
}

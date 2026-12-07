import type { Envelope, Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { AppointmentState } from '@koovela/domain-appointment-state';
import type { Kysely } from 'kysely';
import { SCHEDULING_EXCHANGE, TENANCY_EXCHANGE } from '../domain.ts';
import type { SchedulingProjectionsDb } from '../db.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';

/**
 * Projeção global "Meus agendamentos" (spec 009, US2; REQ-AGE-020/021; research R5):
 * vive em `koovela_projections.scheduling_consumer_appointments_index`, com dados de exibição
 * não sensíveis e zero PII. Tenants nunca lêem esta tabela; ações do consumidor resolvem
 * o `tenant_id` exclusivamente a partir da linha desta projeção pertencente ao próprio consumidor.
 */
export type ConsumerAllowedAction = 'reschedule' | 'cancel' | 'book_again' | 'add_to_calendar';

export interface ConsumerIndexEntry {
  readonly consumer_id: string;
  readonly tenant_id: string;
  readonly appointment_id: string;
  readonly item_kind: 'service' | 'combo';
  readonly item_id: string;
  readonly business_name: string;
  readonly business_slug: string;
  readonly branch_id: string;
  readonly branch_name: string;
  readonly service_name: string;
  readonly professional_id: string;
  readonly professional_display_name: string;
  readonly start_at: Date;
  readonly end_at: Date;
  readonly timezone: string;
  readonly state: AppointmentState;
  readonly establishment_unavailable?: boolean | undefined;
}

export function allowedActionsFor(
  state: AppointmentState,
  unavailable: boolean,
): ConsumerAllowedAction[] {
  if (unavailable) {
    return state === 'CONFIRMADO' ? ['cancel'] : [];
  }
  switch (state) {
    case 'CONFIRMADO':
      return ['reschedule', 'cancel', 'add_to_calendar'];
    case 'EM_ATENDIMENTO':
      return ['add_to_calendar'];
    case 'CONCLUIDO':
      return ['book_again'];
    default:
      return [];
  }
}

export async function upsertConsumerAppointmentIndex(
  projections: Kysely<SchedulingProjectionsDb>,
  entry: ConsumerIndexEntry,
): Promise<void> {
  const unavailable = Boolean(entry.establishment_unavailable);
  const actions = allowedActionsFor(entry.state, unavailable);
  const now = new Date();
  await projections
    .insertInto('scheduling_consumer_appointments_index')
    .values({
      consumer_id: uuidToBin(entry.consumer_id),
      tenant_id: uuidToBin(entry.tenant_id),
      appointment_id: uuidToBin(entry.appointment_id),
      item_kind: entry.item_kind,
      item_id: uuidToBin(entry.item_id),
      business_name: entry.business_name.slice(0, 120),
      business_slug: entry.business_slug.slice(0, 80),
      branch_id: uuidToBin(entry.branch_id),
      branch_name: entry.branch_name.slice(0, 120),
      service_name: entry.service_name.slice(0, 160),
      professional_id: uuidToBin(entry.professional_id),
      professional_display_name: entry.professional_display_name.slice(0, 120),
      start_at: entry.start_at,
      end_at: entry.end_at,
      timezone: entry.timezone,
      state: entry.state,
      establishment_unavailable: unavailable,
      allowed_actions: JSON.stringify(actions),
      updated_at: now,
    })
    .onDuplicateKeyUpdate({
      item_kind: entry.item_kind,
      item_id: uuidToBin(entry.item_id),
      business_name: entry.business_name.slice(0, 120),
      business_slug: entry.business_slug.slice(0, 80),
      branch_id: uuidToBin(entry.branch_id),
      branch_name: entry.branch_name.slice(0, 120),
      service_name: entry.service_name.slice(0, 160),
      professional_id: uuidToBin(entry.professional_id),
      professional_display_name: entry.professional_display_name.slice(0, 120),
      start_at: entry.start_at,
      end_at: entry.end_at,
      timezone: entry.timezone,
      state: entry.state,
      establishment_unavailable: unavailable,
      allowed_actions: JSON.stringify(actions),
      updated_at: now,
    })
    .execute();
}

export async function updateConsumerAppointmentState(
  projections: Kysely<SchedulingProjectionsDb>,
  input: {
    readonly consumerId: string;
    readonly tenantId: string;
    readonly appointmentId: string;
    readonly state: AppointmentState;
    readonly professionalId?: string | undefined;
    readonly professionalDisplayName?: string | undefined;
  },
): Promise<void> {
  const row = await projections
    .selectFrom('scheduling_consumer_appointments_index')
    .select(['establishment_unavailable'])
    .where('consumer_id', '=', uuidToBin(input.consumerId))
    .where('tenant_id', '=', uuidToBin(input.tenantId))
    .where('appointment_id', '=', uuidToBin(input.appointmentId))
    .executeTakeFirst();
  if (!row) return;
  const unavailable = Boolean(Number(row.establishment_unavailable));
  const actions = allowedActionsFor(input.state, unavailable);
  await projections
    .updateTable('scheduling_consumer_appointments_index')
    .set({
      state: input.state,
      ...(input.professionalId ? { professional_id: uuidToBin(input.professionalId) } : {}),
      ...(input.professionalDisplayName ? { professional_display_name: input.professionalDisplayName.slice(0, 120) } : {}),
      allowed_actions: JSON.stringify(actions),
      updated_at: new Date(),
    })
    .where('consumer_id', '=', uuidToBin(input.consumerId))
    .where('tenant_id', '=', uuidToBin(input.tenantId))
    .where('appointment_id', '=', uuidToBin(input.appointmentId))
    .execute();
}

export async function resolveConsumerAppointmentTenant(
  projections: Kysely<SchedulingProjectionsDb>,
  consumerId: string,
  appointmentId: string,
): Promise<{
  readonly tenant_id: string;
  readonly business_name: string;
  readonly business_slug: string;
  readonly branch_name: string;
  readonly service_name: string;
  readonly professional_display_name: string;
  readonly establishment_unavailable: boolean;
} | null> {
  if (!/^[0-9a-f-]{36}$/i.test(consumerId) || !/^[0-9a-f-]{36}$/i.test(appointmentId)) return null;
  const row = await projections
    .selectFrom('scheduling_consumer_appointments_index')
    .selectAll()
    .where('consumer_id', '=', uuidToBin(consumerId))
    .where('appointment_id', '=', uuidToBin(appointmentId))
    .executeTakeFirst();
  if (!row) return null;
  return {
    tenant_id: binToUuid(row.tenant_id),
    business_name: row.business_name,
    business_slug: row.business_slug,
    branch_name: row.branch_name,
    service_name: row.service_name,
    professional_display_name: row.professional_display_name,
    establishment_unavailable: Boolean(Number(row.establishment_unavailable)),
  };
}

export interface MyAppointmentItem {
  readonly appointment_id: string;
  readonly tenant_id: string;
  readonly item_kind: 'service' | 'combo';
  readonly item_id: string;
  readonly business_name: string;
  readonly business_slug: string;
  readonly branch_id: string;
  readonly branch_name: string;
  readonly service_name: string;
  readonly professional_id: string;
  readonly professional_display_name: string;
  readonly start_at: string;
  readonly timezone: string;
  readonly state: AppointmentState;
  readonly establishment_unavailable: boolean;
  readonly allowed_actions: ConsumerAllowedAction[];
}

export async function listMyAppointments(
  projections: Kysely<SchedulingProjectionsDb>,
  consumerId: string,
  opts: {
    readonly scope?: 'upcoming' | 'past' | undefined;
    readonly cursor?: string | undefined;
    readonly limit?: number | undefined;
    readonly now?: Date | undefined;
  } = {},
): Promise<{ readonly items: MyAppointmentItem[]; readonly next_cursor: string | null }> {
  const scope = opts.scope ?? 'upcoming';
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50);
  const now = opts.now ?? new Date();
  const consBin = uuidToBin(consumerId);

  let q = projections
    .selectFrom('scheduling_consumer_appointments_index')
    .selectAll()
    .where('consumer_id', '=', consBin);

  if (scope === 'upcoming') {
    q = q
      .where('state', 'in', ['RASCUNHO', 'PENDENTE_PAGAMENTO', 'CONFIRMADO', 'EM_ATENDIMENTO'])
      .where('end_at', '>=', new Date(now.getTime() - 24 * 3_600_000))
      .orderBy('start_at', 'asc');
  } else {
    q = q
      .where('state', 'in', [
        'CONCLUIDO',
        'CANCELADO_USUARIO',
        'CANCELADO_ESTABELECIMENTO',
        'NO_SHOW',
        'REAGENDADO',
        'EXPIRADO',
      ])
      .orderBy('start_at', 'desc');
  }

  const offset = opts.cursor && /^\d+$/.test(opts.cursor) ? Number(opts.cursor) : 0;
  const rows = await q.limit(limit + 1).offset(offset).execute();
  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;

  const items: MyAppointmentItem[] = slice.map((r) => {
    const unavailable = Boolean(Number(r.establishment_unavailable));
    let parsedActions: ConsumerAllowedAction[];
    try {
      const parsed = typeof r.allowed_actions === 'string' ? JSON.parse(r.allowed_actions) : r.allowed_actions;
      parsedActions = Array.isArray(parsed)
        ? (parsed as ConsumerAllowedAction[])
        : allowedActionsFor(r.state, unavailable);
    } catch {
      parsedActions = allowedActionsFor(r.state, unavailable);
    }
    return {
      appointment_id: binToUuid(r.appointment_id),
      tenant_id: binToUuid(r.tenant_id),
      item_kind: r.item_kind,
      item_id: binToUuid(r.item_id),
      business_name: r.business_name,
      business_slug: r.business_slug,
      branch_id: binToUuid(r.branch_id),
      branch_name: r.branch_name,
      service_name: r.service_name,
      professional_id: binToUuid(r.professional_id),
      professional_display_name: r.professional_display_name,
      start_at: new Date(r.start_at).toISOString(),
      timezone: r.timezone,
      state: r.state,
      establishment_unavailable: unavailable,
      allowed_actions: parsedActions,
    };
  });

  return {
    items,
    next_cursor: hasMore ? String(offset + limit) : null,
  };
}

export const consumerIndexAppointmentsTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: 'scheduling.consumer_appointments_index.appointments',
  bindings: ['scheduling.appointment.#'],
  dlq: 'scheduling.consumer_appointments_index.appointments.dlq',
};

export const consumerIndexTenancyTopology: Topology = {
  exchange: TENANCY_EXCHANGE,
  queue: 'scheduling.consumer_appointments_index.tenancy',
  bindings: ['tenancy.tenant.suspended.v1', 'tenancy.tenant.reactivated.v1'],
  dlq: 'scheduling.consumer_appointments_index.tenancy.dlq',
};

export function consumerIndexAppointmentsConsumer(spaces: () => SchedulingSpaces) {
  return {
    topology: consumerIndexAppointmentsTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const d = (env.data ?? {}) as Record<string, unknown>;
      const consumerId = typeof d.consumer_id === 'string' ? d.consumer_id : undefined;
      const appointmentId = typeof d.appointment_id === 'string' ? d.appointment_id : undefined;
      const toState = typeof d.to_state === 'string' ? (d.to_state as AppointmentState) : undefined;
      const proId = typeof d.professional_id === 'string' ? d.professional_id : undefined;
      if (!env.tenant_id || !consumerId || !appointmentId || !toState) return 'ignored';

      const tdb = spaces().tenant(env.tenant_id);
      const inserted = await tdb
        .insertInto('scheduling_inbox')
        .values({ consumer: 'scheduling.consumer_index.appointments', event_id: env.event_id })
        .ignore()
        .executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';

      await updateConsumerAppointmentState(spaces().projections, {
        consumerId,
        tenantId: env.tenant_id,
        appointmentId,
        state: toState,
        ...(env.event_type === 'scheduling.appointment.professional_changed.v1' && proId
          ? { professionalId: proId }
          : {}),
      });
      return 'applied';
    },
  };
}

export function consumerIndexTenancyConsumer(spaces: () => SchedulingSpaces) {
  return {
    topology: consumerIndexTenancyTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      const unavailable = env.event_type === 'tenancy.tenant.suspended.v1';
      if (!unavailable && env.event_type !== 'tenancy.tenant.reactivated.v1') return 'ignored';

      const tdb = spaces().tenant(env.tenant_id);
      const inserted = await tdb
        .insertInto('scheduling_inbox')
        .values({ consumer: 'scheduling.consumer_index.tenancy', event_id: env.event_id })
        .ignore()
        .executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';

      const rows = await spaces()
        .projections.selectFrom('scheduling_consumer_appointments_index')
        .select(['consumer_id', 'appointment_id', 'state'])
        .where('tenant_id', '=', uuidToBin(env.tenant_id))
        .execute();

      for (const r of rows) {
        await spaces()
          .projections.updateTable('scheduling_consumer_appointments_index')
          .set({
            establishment_unavailable: unavailable,
            allowed_actions: JSON.stringify(allowedActionsFor(r.state, unavailable)),
            updated_at: new Date(),
          })
          .where('consumer_id', '=', r.consumer_id)
          .where('tenant_id', '=', uuidToBin(env.tenant_id))
          .where('appointment_id', '=', r.appointment_id)
          .execute();
      }
      return 'applied';
    },
  };
}

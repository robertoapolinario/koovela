import { evaluatePolicy } from '@koovela/domain-policy';
import { AppError } from '@koovela/platform-errors';
import { binToUuid } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import type { AppointmentRow } from '../appointments/transition.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { policyVersionOf } from './consequence.ts';

type Db = Kysely<SchedulingTenantDb> | Transaction<SchedulingTenantDb>;
type ChainRow = Pick<AppointmentRow, 'rescheduled_from_id'>;

/**
 * Remarcações já feitas pelo consumidor neste agendamento (REQ-POL-001), contadas pela cadeia
 * `rescheduled_from_id`. A remarcação feita pela equipe não consome o limite de quem foi remarcado.
 */
export async function consumerRescheduleCount(db: Db, row: ChainRow): Promise<number> {
  let count = 0;
  let previous = row.rescheduled_from_id;
  while (previous) {
    const [old, moved] = [
      await db.selectFrom('scheduling_appointment').select('rescheduled_from_id').where('appointment_id', '=', previous).executeTakeFirst(),
      await db
        .selectFrom('scheduling_appointment_transition')
        .select('actor_type')
        .where('appointment_id', '=', previous)
        .where('to_state', '=', 'REAGENDADO')
        .executeTakeFirst(),
    ];
    if (moved?.actor_type === 'consumer') count += 1;
    previous = old?.rescheduled_from_id ?? null;
  }
  return count;
}

export interface ConsumerActions {
  readonly canCancel: boolean;
  readonly canReschedule: boolean;
}

/**
 * O que o consumidor pode fazer sozinho com um agendamento confirmado, pela política congelada (spec 010,
 * US3; REQ-POL-001/020): remarcar só no prazo e dentro do limite; cancelar fora do prazo só se o
 * estabelecimento não bloqueou. A equipe não passa por aqui. Sem política, nada é restrito.
 */
export async function consumerActionsAllowed(db: Db, row: AppointmentRow, now: Date): Promise<ConsumerActions> {
  if (row.state !== 'CONFIRMADO') return { canCancel: true, canReschedule: true };
  const version = await policyVersionOf(db, row, now);
  if (!version) return { canCancel: true, canReschedule: true };
  const ev = evaluatePolicy(
    version,
    {
      appointment_id: binToUuid(row.appointment_id),
      service_id: binToUuid(row.item_id),
      consumer_id: binToUuid(row.consumer_id),
      start_at: new Date(row.start_at),
      price_cents: 0n,
      deposit_paid_cents: 0n,
      reschedule_count: version.reschedule_limit === null ? 0 : await consumerRescheduleCount(db, row),
      is_package: false,
      is_health: false,
      health_deposit_cents: null,
    },
    now,
    { no_show_count_12m: 0, has_recent_no_show_90d: false, is_new_consumer: false },
  );
  return { canCancel: ev.can_cancel, canReschedule: ev.can_reschedule };
}

/** Recusa a ação do consumidor que a política deixa só com o estabelecimento. */
export async function assertConsumerAction(db: Db, row: AppointmentRow, now: Date, action: 'cancel' | 'reschedule'): Promise<void> {
  const allowed = await consumerActionsAllowed(db, row, now);
  if (action === 'cancel' && !allowed.canCancel) throw new AppError('scheduling.policy_disallowed', 409);
  if (action === 'reschedule' && !allowed.canReschedule) throw new AppError('scheduling.reschedule_not_allowed', 409);
}

/** Confere todas as vezes antes de mudar a primeira: a mudança em bloco não para no meio. */
export async function assertConsumerActionOnAll(
  db: Db,
  appointmentIds: readonly Buffer[],
  now: Date,
  action: 'cancel' | 'reschedule',
): Promise<void> {
  if (appointmentIds.length === 0) return;
  const rows = await db.selectFrom('scheduling_appointment').selectAll().where('appointment_id', 'in', [...appointmentIds]).execute();
  for (const row of rows) await assertConsumerAction(db, row as AppointmentRow, now, action);
}

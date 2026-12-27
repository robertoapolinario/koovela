import { FUTURE_APPOINTMENT_LIMIT } from '@koovela/domain-appointment-state';
import { AppError } from '@koovela/platform-errors';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { Transaction } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';

/**
 * Contador transacional de agendamentos futuros ativos por consumidor e negócio (REQ-AGE-017; CONST 5):
 * canais do consumidor têm limite de 5; canais da equipe podem exceder com confirmação.
 */
export async function assertFutureLimitForConsumer(
  trx: Transaction<SchedulingTenantDb>,
  input: { readonly businessId: string; readonly consumerId: string },
): Promise<number> {
  const bizBin = uuidToBin(input.businessId);
  const consBin = uuidToBin(input.consumerId);
  await trx
    .insertInto('scheduling_consumer_future_counter')
    .values({ business_id: bizBin, consumer_id: consBin, future_count: 0 })
    // O upsert já pega a trava exclusiva; INSERT IGNORE seguido de FOR UPDATE dá deadlock entre pedidos simultâneos.
    .onDuplicateKeyUpdate({ consumer_id: consBin })
    .execute();

  const row = await trx
    .selectFrom('scheduling_consumer_future_counter')
    .select('future_count')
    .where('business_id', '=', bizBin)
    .where('consumer_id', '=', consBin)
    .forUpdate()
    .executeTakeFirst();

  const count = Number(row?.future_count ?? 0);
  if (count >= FUTURE_APPOINTMENT_LIMIT) {
    throw new AppError('scheduling.future_limit_reached', 409);
  }
  return count;
}

export async function incrementFutureCounter(
  trx: Transaction<SchedulingTenantDb>,
  input: {
    readonly businessId: string;
    readonly consumerId: string;
    readonly enforceLimit: boolean;
    readonly now: Date;
  },
): Promise<number> {
  const bizBin = uuidToBin(input.businessId);
  const consBin = uuidToBin(input.consumerId);
  await trx
    .insertInto('scheduling_consumer_future_counter')
    .values({ business_id: bizBin, consumer_id: consBin, future_count: 0 })
    // O upsert já pega a trava exclusiva; INSERT IGNORE seguido de FOR UPDATE dá deadlock entre pedidos simultâneos.
    .onDuplicateKeyUpdate({ consumer_id: consBin })
    .execute();

  const row = await trx
    .selectFrom('scheduling_consumer_future_counter')
    .select('future_count')
    .where('business_id', '=', bizBin)
    .where('consumer_id', '=', consBin)
    .forUpdate()
    .executeTakeFirst();

  const count = Number(row?.future_count ?? 0);
  if (input.enforceLimit && count >= FUTURE_APPOINTMENT_LIMIT) {
    throw new AppError('scheduling.future_limit_reached', 409);
  }
  const next = count + 1;
  await trx
    .updateTable('scheduling_consumer_future_counter')
    .set({ future_count: next, updated_at: input.now })
    .where('business_id', '=', bizBin)
    .where('consumer_id', '=', consBin)
    .execute();
  return next;
}

export async function decrementFutureCounter(
  trx: Transaction<SchedulingTenantDb>,
  input: { readonly businessId: string; readonly consumerId: string; readonly now: Date },
): Promise<void> {
  await trx
    .updateTable('scheduling_consumer_future_counter')
    .set((eb) => ({ future_count: eb('future_count', '-', 1), updated_at: input.now }))
    .where('business_id', '=', uuidToBin(input.businessId))
    .where('consumer_id', '=', uuidToBin(input.consumerId))
    .where('future_count', '>', 0)
    .execute();
}

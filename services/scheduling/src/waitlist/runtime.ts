import type { Envelope, Topology } from '@koovela/platform-outbox';
import { localDateIsoOf } from '@koovela/domain-time-grid';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import type { SchedulingGlobalDb, SchedulingTenantDb } from '../db.ts';
import { IDENTITY_EXCHANGE, SCHEDULING_EXCHANGE } from '../domain.ts';
import { listAllTenantIdsFromSchemata } from '../events.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { closeEntries, expireWaitlistEntries, OPEN_STATES, removeFromIndex, waitlistTenantsOf } from './entry.ts';

const topology = (exchange: string, name: string, eventType: string): Topology => ({
  exchange,
  queue: `scheduling.waitlist.${name}`,
  bindings: [eventType],
  dlq: `scheduling.waitlist.${name}.dlq`,
});

export const waitlistAutoCloseTopology = topology(SCHEDULING_EXCHANGE, 'auto_close', 'scheduling.appointment.confirmed.v1');
export const waitlistConsumerDeactivatedTopology = topology(IDENTITY_EXCHANGE, 'consumer_deactivated', 'identity.consumer.deactivated.v1');

/** Marca o evento como tratado na mesma transação do efeito: se ela falhar, a reentrega tenta de novo. */
export async function firstDelivery(trx: Transaction<SchedulingTenantDb>, consumer: string, eventId: string): Promise<boolean> {
  const inserted = await trx.insertInto('scheduling_inbox').values({ consumer, event_id: eventId }).ignore().executeTakeFirst();
  return Number(inserted.numInsertedOrUpdatedRows ?? 0n) > 0;
}

/** Agendou o mesmo serviço no período por outro caminho: a entrada sai da fila sozinha (REQ-FIL-004). */
export function waitlistAutoCloseConsumer(spaces: () => SchedulingSpaces) {
  return {
    topology: waitlistAutoCloseTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const d = (env.data ?? {}) as Partial<Record<'consumer_id' | 'appointment_id' | 'business_id' | 'item_kind' | 'item_id' | 'start_at' | 'timezone', string>>;
      const { tenant_id: tenantId } = env;
      if (!tenantId || !d.consumer_id || !d.business_id || !d.item_id || !d.start_at || !d.timezone) return 'ignored';
      const { consumer_id, business_id, item_id } = d;
      const day = localDateIsoOf(new Date(d.start_at), d.timezone);
      const entries = await spaces()
        .tenant(tenantId)
        .transaction()
        .execute(async (trx) => {
          if (!(await firstDelivery(trx, 'scheduling.waitlist.auto_close', env.event_id))) return null;
          const rows = await trx
            .selectFrom('scheduling_waitlist_entry')
            .select('entry_id')
            .where('consumer_id', '=', uuidToBin(consumer_id))
            .where('business_id', '=', uuidToBin(business_id))
            .where('item_kind', '=', d.item_kind === 'combo' ? 'combo' : 'service')
            .where('item_id', '=', uuidToBin(item_id))
            .where('state', 'in', OPEN_STATES)
            .where('period_from', '<=', day)
            .where('period_to', '>=', day)
            // Quem entrou na fila depois de agendar quer outro horário; o evento atrasado não a encerra.
            .where('queued_at', '<=', new Date(env.occurred_at))
            .execute();
          const ctx = { tenantId, actorType: 'system', actorId: 'system:waitlist', correlationId: env.correlation_id } as const;
          // Confirmou a vaga que a fila ofereceu: a entrada foi atendida, e não encerrada por outro caminho.
          const served = d.appointment_id ? await entryOfAppointment(trx, d.appointment_id) : null;
          if (served) await closeEntries(trx, [served], 'fulfilled', new Date(), ctx);
          const ids = rows.map((r) => r.entry_id).filter((id) => !served?.equals(id));
          await closeEntries(trx, ids, 'closed_auto', new Date(), ctx);
          return served ? [served, ...ids] : ids;
        });
      if (!entries) return 'duplicate';
      await removeFromIndex(spaces().platform, entries);
      return 'applied';
    },
  };
}

/** Entrada da fila que gerou o agendamento, quando ele veio de uma oferta aceita. */
async function entryOfAppointment(trx: Transaction<SchedulingTenantDb>, appointmentId: string): Promise<Buffer | null> {
  const appointment = await trx.selectFrom('scheduling_appointment').select(['origin', 'origin_ref']).where('appointment_id', '=', uuidToBin(appointmentId)).executeTakeFirst();
  if (appointment?.origin !== 'waitlist' || !appointment.origin_ref) return null;
  const offer = await trx.selectFrom('scheduling_slot_offer').select('entry_id').where('offer_id', '=', uuidToBin(appointment.origin_ref)).executeTakeFirst();
  return offer?.entry_id ?? null;
}

/** Conta excluída (LGPD): encerra as entradas abertas em todos os tenants e apaga o índice do consumidor. */
export function waitlistConsumerDeactivatedConsumer(spaces: () => SchedulingSpaces) {
  return {
    topology: waitlistConsumerDeactivatedTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const d = (env.data ?? {}) as { consumer_id?: unknown };
      if (typeof d.consumer_id !== 'string') return 'ignored';
      const consumer = uuidToBin(d.consumer_id);
      for (const tenantId of await waitlistTenantsOf(spaces().platform, d.consumer_id)) {
        await spaces()
          .tenant(tenantId)
          .transaction()
          .execute(async (trx) => {
            const rows = await trx.selectFrom('scheduling_waitlist_entry').select('entry_id').where('consumer_id', '=', consumer).where('state', 'in', OPEN_STATES).execute();
            await closeEntries(
              trx,
              rows.map((r) => r.entry_id),
              'cancelled',
              new Date(),
              { tenantId, actorType: 'system', actorId: 'system:lgpd', correlationId: env.correlation_id },
            );
          });
      }
      // Por último: se um tenant falhar, a reentrega ainda sabe quais faltam.
      await spaces().platform.deleteFrom('scheduling_waitlist_consumer_index').where('consumer_id', '=', consumer).execute();
      return 'applied';
    },
  };
}

/** A cada 5 min, encerra as entradas vencidas de todos os tenants. */
export function waitlistExpireJob(spaces: () => SchedulingSpaces) {
  return {
    name: 'waitlist-expire',
    everyMs: 300_000,
    async run(db: Kysely<SchedulingGlobalDb>): Promise<number> {
      let total = 0;
      for (const tenantId of await listAllTenantIdsFromSchemata(db)) {
        total += await expireWaitlistEntries({ tenant: spaces().tenant(tenantId), platform: spaces().platform }, tenantId).catch((e: { code?: string }) => {
          if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return 0;
          throw e;
        });
      }
      return total;
    },
  };
}

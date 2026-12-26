import type { Envelope, Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import { IDENTITY_EXCHANGE } from '../domain.ts';
import { releaseOccupancy } from '../occupancy/release.ts';
import { endSeriesOfDeletedConsumer } from '../series/lifecycle.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { decrementFutureCounter } from './counters.ts';
import { transitionAppointment, type AppointmentRow } from './transition.ts';

export const consumerDeactivatedTopology: Topology = {
  exchange: IDENTITY_EXCHANGE,
  queue: 'scheduling.consumer_deactivated.cleanup',
  bindings: ['identity.consumer.deactivated.v1'],
  dlq: 'scheduling.consumer_deactivated.cleanup.dlq',
};

/**
 * Consumidor de exclusão/desativação de conta do consumidor (T061; LGPD):
 * limpa índice global em `koovela_projections`, anonimiza nome em cache nos tenants envolvidos,
 * remove notas não concluídas, encerra as séries (013) e cancela agendamentos em aberto liberando ocupações.
 */
export function consumerDeactivatedConsumer(
  spaces: () => SchedulingSpaces,
  cache?: () => FreeTimeCache | undefined,
) {
  return {
    topology: consumerDeactivatedTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const d = (env.data ?? {}) as Record<string, unknown>;
      const consumerId =
        typeof d.consumer_id === 'string'
          ? d.consumer_id
          : typeof d.subject_id === 'string'
            ? d.subject_id
            : undefined;
      if (!consumerId) return 'ignored';

      const consBin = uuidToBin(consumerId);
      const indexed = await spaces()
        .projections.selectFrom('scheduling_consumer_appointments_index')
        .select(['tenant_id', 'appointment_id'])
        .where('consumer_id', '=', consBin)
        .execute();

      const tenantIds = new Set<string>(indexed.map((r) => binToUuid(r.tenant_id)));
      if (env.tenant_id) tenantIds.add(env.tenant_id);

      const now = new Date();
      for (const tenantId of tenantIds) {
        const tenant = spaces().tenant(tenantId);
        await tenant.transaction().execute(async (trx) => {
          // Marca de processado na mesma transação: se a limpeza falhar, a reentrega tenta de novo.
          const inserted = await trx
            .insertInto('scheduling_inbox')
            .values({ consumer: 'scheduling.consumer_deactivated', event_id: env.event_id })
            .ignore()
            .executeTakeFirst();
          if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) === 0) return;

          // Séries primeiro: o cancelamento das vezes não pode disparar a criação de outras (013, T044).
          await endSeriesOfDeletedConsumer(trx, { tenantId, consumerId, correlationId: env.correlation_id, now });

          await trx
            .updateTable('scheduling_client_link')
            .set({ display_name_cache: 'Conta excluída', updated_at: now })
            .where('consumer_id', '=', consBin)
            .execute();

          await trx
            .updateTable('scheduling_appointment')
            .set({ note: null, updated_at: now })
            .where('consumer_id', '=', consBin)
            .where('state', '!=', 'CONCLUIDO')
            .execute();

          const openRows = await trx
            .selectFrom('scheduling_appointment')
            .selectAll()
            .where('consumer_id', '=', consBin)
            .where('state', 'in', ['RASCUNHO', 'PENDENTE_PAGAMENTO', 'CONFIRMADO'])
            .forUpdate()
            .execute();

          for (const row of openRows) {
            if (row.occupancy_id) {
              await releaseOccupancy(
                { tenant, trx, projections: spaces().projections, cache: cache?.(), now: () => now },
                { tenantId, occupancyId: binToUuid(row.occupancy_id), reason: 'cancelled', correlationId: env.correlation_id },
              );
            }
            const wasConfirmed = row.state === 'CONFIRMADO';
            await transitionAppointment(trx, {
              tenantId,
              row: row as AppointmentRow,
              toState: 'CANCELADO_USUARIO',
              actorType: 'system',
              actorId: 'system:lgpd',
              origin: row.origin,
              reason: 'consumer_deactivated',
              occurredAt: now,
              correlationId: env.correlation_id,
            });
            // Ocorrência de série não conta no limite de futuros (REQ-SER-005).
            if (wasConfirmed && row.origin !== 'series') {
              await decrementFutureCounter(trx, {
                businessId: binToUuid(row.business_id),
                consumerId,
                now,
              });
            }
          }
        });
      }

      await spaces()
        .projections.deleteFrom('scheduling_consumer_appointments_index')
        .where('consumer_id', '=', consBin)
        .execute();

      return 'applied';
    },
  };
}

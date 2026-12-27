import type { Envelope, Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { publishAgendaEvent } from '../agenda/stream.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import { updateConsumerAppointmentState } from '../projections/consumer-index.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { incrementFutureCounter } from './counters.ts';
import { parseFrozen, transitionAppointment, type AppointmentRow } from './transition.ts';

export const PAYMENTS_EXCHANGE = 'payments.events';

export const paymentApprovedTopology: Topology = {
  exchange: PAYMENTS_EXCHANGE,
  queue: 'scheduling.payments.approved',
  bindings: ['payments.payment.approved.v1'],
  dlq: 'scheduling.payments.approved.dlq',
};

/**
 * Consumidor de `payments.payment.approved.v1` (REQ-PAG-022; SC-002):
 * bloqueia `scheduling_appointment FOR UPDATE`, promove `PENDENTE_PAGAMENTO` (ou `RASCUNHO`)
 * para `CONFIRMADO` de forma idempotente, promove a ocupação para definitiva, atualiza projeção
 * do consumidor e publica evento na agenda. Se o agendamento já estiver `EXPIRADO`, mantém
 * intocado (o estorno automático de pagamento tardio é responsabilidade do domínio `payments`).
 */
export function paymentApprovedConsumer(
  spaces: () => SchedulingSpaces,
  cache?: () => FreeTimeCache | undefined,
) {
  return {
    topology: paymentApprovedTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const data = (env.data ?? {}) as Record<string, unknown>;
      const appointmentId = typeof data.appointment_id === 'string' ? data.appointment_id : undefined;
      const tenantId = typeof env.tenant_id === 'string' && env.tenant_id.length > 0 ? env.tenant_id : undefined;
      if (!appointmentId || !tenantId) return 'ignored';

      const tenant = spaces().tenant(tenantId);
      const inserted = await tenant
        .insertInto('scheduling_inbox')
        .values({ consumer: 'scheduling.payments.approved', event_id: env.event_id })
        .ignore()
        .executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) === 0) {
        return 'duplicate';
      }

      const now = new Date();
      const apptBin = uuidToBin(appointmentId);

      const outcome = await tenant.transaction().execute(async (trx) => {
        const row = await trx
          .selectFrom('scheduling_appointment')
          .selectAll()
          .where('appointment_id', '=', apptBin)
          .forUpdate()
          .executeTakeFirst();

        if (!row) {
          return { status: 'not_found' as const };
        }
        if (row.state === 'CONFIRMADO') {
          return { status: 'already_confirmed' as const };
        }
        if (row.state !== 'PENDENTE_PAGAMENTO' && row.state !== 'RASCUNHO') {
          return { status: 'ignored_state' as const };
        }

        if (row.occupancy_id) {
          const occ = await trx
            .selectFrom('scheduling_occupancy')
            .select(['occupancy_id', 'kind', 'released_at'])
            .where('occupancy_id', '=', row.occupancy_id)
            .forUpdate()
            .executeTakeFirst();

          if (occ && occ.released_at === null && occ.kind === 'hold') {
            await trx
              .updateTable('scheduling_occupancy')
              .set({
                kind: 'definitive',
                confirmed_at: now,
                expires_at: null,
                appointment_id: row.appointment_id,
              })
              .where('occupancy_id', '=', row.occupancy_id)
              .execute();
          }
        }

        const consumerId = binToUuid(row.consumer_id);
        // Ocorrência de série não conta no limite de futuros (REQ-SER-005).
        if (row.origin !== 'series') {
          await incrementFutureCounter(trx, {
            businessId: binToUuid(row.business_id),
            consumerId,
            enforceLimit: false,
            now,
          });
        }

        const amountObj =
          data.amount && typeof data.amount === 'object' ? (data.amount as Record<string, unknown>) : undefined;
        const rawAmount = data.amount_cents ?? amountObj?.amount_cents;
        const paidCents =
          typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount > 0
            ? BigInt(Math.trunc(rawAmount))
            : typeof rawAmount === 'bigint' && rawAmount > 0n
              ? rawAmount
              : undefined;
        const extraPatch =
          paidCents !== undefined
            ? { frozen: JSON.stringify({ ...parseFrozen(row.frozen), deposit_paid_cents: paidCents.toString() }) }
            : undefined;

        const { updatedRow, eventType } = await transitionAppointment(trx, {
          tenantId,
          row: row as AppointmentRow,
          toState: 'CONFIRMADO',
          actorType: 'system',
          actorId: 'system:payments',
          origin: row.origin,
          reason: 'payment_approved',
          extraPatch,
          occurredAt: now,
          correlationId: env.correlation_id,
        });

        return {
          status: 'applied' as const,
          consumerId,
          branchId: binToUuid(updatedRow.branch_id),
          eventType,
        };
      });

      if (outcome.status !== 'applied') {
        return outcome.status;
      }

      await updateConsumerAppointmentState(spaces().projections, {
        consumerId: outcome.consumerId,
        tenantId,
        appointmentId,
        state: 'CONFIRMADO',
      });

      publishAgendaEvent({
        tenantId,
        branchId: outcome.branchId,
        appointmentId,
        state: 'CONFIRMADO',
        eventType: outcome.eventType,
        occurredAt: now,
      });

      // Touch cache reference if provided (free-time stays reserved since occupancy was already held)
      void cache?.();

      return 'applied';
    },
  };
}

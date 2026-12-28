import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { DomainModule } from '@koovela/platform-runtime';
import { z } from 'zod';
import type { DeliverDeps } from '../dispatch/deliver-types.ts';
import { deliverMessage } from '../dispatch/deliver.ts';
import { queueMessage } from '../messages/messages.ts';
import { applyOnce } from './once.ts';

const CONSUMER = 'notification.payments.chargeback_opened';
const PAYMENTS_EXCHANGE = 'payments.events';

/**
 * Topologia do consumidor de contestação de pagamento aberta (spec 011 / 012).
 * Consome `payments.chargeback.notify_requested.v1` no envelope comum emitido por `services/payments/src/index.ts`.
 */
export const chargebackTopology: Topology = {
  exchange: PAYMENTS_EXCHANGE,
  queue: CONSUMER,
  bindings: ['payments.chargeback.notify_requested.v1'],
  dlq: `${CONSUMER}.dlq`,
};

const eventData = z.object({
  chargeback_id: z.uuid(),
  payment_id: z.uuid(),
  appointment_id: z.uuid().nullable().optional(),
  amount_cents: z.number().int().nonnegative(),
  due_at: z.string().nullable().optional(),
  reason_code: z.string().nullable().optional(),
});

/**
 * Enfileira um aviso `chargeback_opened` para cada Proprietário (`role === 'owner'`) do estabelecimento,
 * uma vez por `event_id` (sem PII no contexto nem em log).
 */
export async function applyChargebackEvent(deps: DeliverDeps, env: Envelope): Promise<string[]> {
  if (!env.tenant_id || env.event_type !== 'payments.chargeback.notify_requested.v1') return [];
  if (!deps.staff) throw new Error('aviso de chargeback sem configuração de equipe (deps.staff)');
  const e = eventData.parse(env.data);
  const businesses = await deps.ports.businesses(env.tenant_id);
  const business = businesses[0];
  const branchId = business?.branches[0]?.branch_id ?? business?.business_id;
  if (!branchId) return [];

  const recipients = await deps.staff.recipients({
    tenantId: env.tenant_id,
    branchId,
    professionalId: null,
  });
  const owners = recipients.filter((r) => r.role === 'owner');
  if (owners.length === 0) return [];

  const queued: string[] = [];
  await applyOnce(
    deps.spaces,
    { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id },
    async (trx) => {
      for (const owner of owners) {
        const id = await queueMessage(trx, {
          key: `${env.event_id}:${owner.person_id}`,
          typeCode: 'chargeback_opened',
          consumerId: owner.person_id,
          ...(e.appointment_id ? { appointmentId: e.appointment_id } : {}),
          context: {
            branch_id: branchId,
            ...(business?.business_id ? { business_id: business.business_id } : {}),
            chargeback_id: e.chargeback_id,
            payment_id: e.payment_id,
            amount_cents: String(e.amount_cents),
            due_at: e.due_at ?? null,
            reason_code: e.reason_code ?? null,
          },
        });
        if (id) queued.push(id);
      }
      return queued[0] ?? null;
    },
  );
  return queued;
}

type Consumer = NonNullable<DomainModule['consumers']>[number];

export function chargebackConsumer(deps: () => DeliverDeps): Consumer {
  return {
    topology: chargebackTopology,
    async handle(_db, env) {
      if (!env.tenant_id) return 'ignored';
      const d = deps();
      const ids = await applyChargebackEvent(d, env);
      for (const id of ids) {
        await deliverMessage(d, env.tenant_id, id);
      }
      return ids.length > 0 ? 'sent' : 'ignored';
    },
  };
}

import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { DomainModule } from '@koovela/platform-runtime';
import { uuidToBin } from '@koovela/platform-tenancy';
import { z } from 'zod';
import type { EngagementSpaces } from '../tenant-db.ts';
import { applyOnce } from './once.ts';

const CONSUMER = 'engagement.on_site_payments';
const VOIDED = 'payments.payment.voided.v1';

export const paymentsTopology: Topology = { exchange: 'payments.events', queue: CONSUMER, bindings: ['payments.payment.on_site_recorded.v1', VOIDED], dlq: `${CONSUMER}.dlq` };

/** Só os campos usados aqui (contrato `payments-events.asyncapi.yaml`). O id do pagamento é texto opaco na 012. */
const paymentData = z.object({ payment_id: z.string().min(1).max(64), appointment_id: z.uuid().nullish(), method: z.string().nullish() });

/** Guarda que o atendimento foi pago no local, sem valor nem forma de pagamento (REQ-AVA-041). */
export async function applyPaymentEvent(spaces: EngagementSpaces, env: Envelope): Promise<boolean> {
  if (!env.tenant_id) return false;
  const { payment_id, appointment_id, method } = paymentData.parse(env.data);
  if (!appointment_id || !method?.startsWith('on_site')) return false;
  const voided = env.event_type === VOIDED;
  return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, async (trx) => {
    const insert = trx.insertInto('engagement_on_site_payment').values({ payment_id, appointment_id: uuidToBin(appointment_id), voided });
    // A anulação vale mesmo que chegue antes do registro.
    await (voided ? insert.onDuplicateKeyUpdate({ voided: true }) : insert.ignore()).execute();
  });
}

type Consumer = NonNullable<DomainModule['consumers']>[number];

export const paymentsConsumer = (spaces: () => EngagementSpaces): Consumer => ({
  topology: paymentsTopology,
  handle: (_db, env) => applyPaymentEvent(spaces(), env),
});

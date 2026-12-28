import { sql } from 'kysely';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { DomainModule } from '@koovela/platform-runtime';
import { uuidToBin } from '@koovela/platform-tenancy';
import { z } from 'zod';
import type { EngagementSpaces } from '../tenant-db.ts';
import { applyOnce } from './once.ts';

/**
 * Fatos da ficha e da base de consumidores que vêm de outros domínios (spec 020 US5, T031; REQ-ANO-040/043):
 * pagamentos e saldos de pacote da 012 e situação das séries da 013. Os agendamentos já chegam por
 * `events/scheduling.ts`. Cada evento vale uma vez e pode chegar fora de ordem.
 */
const PAYMENTS = 'engagement.records_payments';
const SERIES = 'engagement.records_series';

const PAID = ['payments.payment.approved.v1', 'payments.payment.on_site_recorded.v1'];
const VOIDED = 'payments.payment.voided.v1';
const REFUNDED = 'payments.refund.succeeded.v1';
const BALANCE = 'payments.balance.changed.v1';

export const recordsPaymentsTopology: Topology = { exchange: 'payments.events', queue: PAYMENTS, bindings: [...PAID, VOIDED, REFUNDED, BALANCE], dlq: `${PAYMENTS}.dlq` };

export const recordsSeriesTopology: Topology = {
  exchange: 'scheduling.events',
  queue: SERIES,
  bindings: ['created', 'rule_changed', 'paused', 'resumed', 'paused_for_no_shows', 'awaiting_payment', 'ended', 'professional_transferred'].map((e) => `scheduling.series.${e}.v1`),
  dlq: `${SERIES}.dlq`,
};

/** Só os campos usados aqui (contrato `payments-events.asyncapi.yaml`). O id do pagamento é texto opaco na 012. */
const paymentData = z.object({ payment_id: z.string().min(1).max(64), appointment_id: z.uuid().nullish(), amount_cents: z.number().int().nonnegative() });
const voidedData = paymentData.pick({ payment_id: true });
const balanceData = z.object({ account_id: z.uuid(), consumer_id: z.uuid(), business_id: z.uuid(), balance: z.number().int(), expires_at: z.coerce.date().nullish() });
const seriesData = z.object({ series_id: z.uuid(), consumer_id: z.uuid(), state: z.string().min(1).max(32) });

const EMPTY_PAYMENT = { appointment_id: null, amount_cents: 0n, refunded_cents: 0n, voided: false, paid_at: null };

export async function applyRecordsPaymentEvent(spaces: EngagementSpaces, env: Envelope): Promise<boolean> {
  if (!env.tenant_id) return false;
  const event = { tenantId: env.tenant_id, consumer: PAYMENTS, eventId: env.event_id };
  const occurredAt = new Date(env.occurred_at);

  if (env.event_type === BALANCE) {
    const e = balanceData.parse(env.data);
    return applyOnce(spaces, event, async (trx) => {
      const id = uuidToBin(e.account_id);
      const values = { business_id: uuidToBin(e.business_id), consumer_id: uuidToBin(e.consumer_id), balance: e.balance, expires_at: e.expires_at ?? null, last_event_at: occurredAt };
      const inserted = await trx.insertInto('engagement_records_balance').ignore().values({ account_id: id, ...values }).executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) > 0) return;
      await trx.updateTable('engagement_records_balance').set(values).where('account_id', '=', id).where('last_event_at', '<=', occurredAt).execute();
    });
  }

  if (env.event_type === VOIDED) {
    const { payment_id } = voidedData.parse(env.data);
    return applyOnce(spaces, event, async (trx) => {
      await trx.insertInto('engagement_records_payment').values({ ...EMPTY_PAYMENT, payment_id, voided: true }).onDuplicateKeyUpdate({ voided: true }).execute();
    });
  }

  const e = paymentData.parse(env.data);
  if (env.event_type === REFUNDED) {
    return applyOnce(spaces, event, async (trx) => {
      await trx
        .insertInto('engagement_records_payment')
        .values({ ...EMPTY_PAYMENT, payment_id: e.payment_id, refunded_cents: BigInt(e.amount_cents) })
        .onDuplicateKeyUpdate({ refunded_cents: sql`refunded_cents + ${e.amount_cents}` })
        .execute();
    });
  }

  const paid = { appointment_id: e.appointment_id ? uuidToBin(e.appointment_id) : null, amount_cents: BigInt(e.amount_cents), paid_at: occurredAt };
  return applyOnce(spaces, event, async (trx) => {
    await trx.insertInto('engagement_records_payment').values({ ...EMPTY_PAYMENT, payment_id: e.payment_id, ...paid }).onDuplicateKeyUpdate(paid).execute();
  });
}

export async function applyRecordsSeriesEvent(spaces: EngagementSpaces, env: Envelope): Promise<boolean> {
  if (!env.tenant_id) return false;
  const e = seriesData.parse(env.data);
  const occurredAt = new Date(env.occurred_at);
  return applyOnce(spaces, { tenantId: env.tenant_id, consumer: SERIES, eventId: env.event_id }, async (trx) => {
    const id = uuidToBin(e.series_id);
    const values = { consumer_id: uuidToBin(e.consumer_id), state: e.state, last_event_at: occurredAt };
    const inserted = await trx.insertInto('engagement_records_series').ignore().values({ series_id: id, ...values }).executeTakeFirst();
    if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) > 0) return;
    await trx.updateTable('engagement_records_series').set(values).where('series_id', '=', id).where('last_event_at', '<=', occurredAt).execute();
  });
}

type Consumer = NonNullable<DomainModule['consumers']>[number];

export const recordsConsumers = (spaces: () => EngagementSpaces): Consumer[] => [
  { topology: recordsPaymentsTopology, handle: (_db, env) => applyRecordsPaymentEvent(spaces(), env) },
  { topology: recordsSeriesTopology, handle: (_db, env) => applyRecordsSeriesEvent(spaces(), env) },
];

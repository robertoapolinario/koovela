import { randomUUID } from 'node:crypto';
import { applyPending, db as openMigrationDb, loadDomainMigrations, type DbAccess } from '@koovela/migrations';
import { amqpPublisher, assertTopology, connect, consume, envelopeSchema, relayOnce, type Envelope, type Topology } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startMysql, startRabbit, type StartedMySqlContainer, type StartedRabbitMQContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyPaymentEvent, paymentsTopology } from '../../engagement/src/events/payments.ts';
import type { EngagementSpaces } from '../../engagement/src/tenant-db.ts';
import { paymentApprovedTopology } from '../../scheduling/src/appointments/on-payment-approved.ts';
import { notifyExpiringSoon } from './balances/expiring-soon-job.ts';
import { creditPackage } from './balances/ledger.ts';
import { createPaymentRequest } from './checkout/payment-request.ts';
import { recordOnSitePayment, voidOnSitePayment, type OnSiteActor } from './on-site/on-site.ts';

/**
 * Eventos gravados no outbox passam pelo mesmo esquema estrito que os consumidores aplicam (CONST IX);
 * fora dele a mensagem vai direto para a DLQ.
 */
const SCHEMA = 't_0190f0a12b3c7d4e8f506a7b8c9d0e03';
const ENGAGEMENT_SCHEMA = 't_eng_0190f0a12b3c7d4e8f506a7b8c9d0e03';
const TENANT_ID = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e03';
const NOW = new Date('2026-12-10T12:00:00.000Z');
const actor: OnSiteActor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'receptionist',
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

const expiringSoonTopology: Topology = {
  exchange: 'payments.events',
  queue: 'notification.payments.expiring_soon',
  bindings: ['payments.balance.expiring_soon.v1'],
  dlq: 'notification.payments.expiring_soon.dlq',
};

const paymentRequestTopology: Topology = {
  exchange: 'payments.events',
  queue: 'notification.payments.payment_request',
  bindings: ['payments.payment_request.created.v1'],
  dlq: 'notification.payments.payment_request.dlq',
};

let mysql: StartedMySqlContainer;
let rabbit: StartedRabbitMQContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let engagementDb: Kysely<any>;
let engagementSpaces: EngagementSpaces;
let amqpConn: Awaited<ReturnType<typeof connect>>;
let ch: Awaited<ReturnType<Awaited<ReturnType<typeof connect>>['createConfirmChannel']>>;

beforeAll(async () => {
  [mysql, rabbit] = await Promise.all([startMysql(), startRabbit()]);
  const access: DbAccess = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = openMigrationDb(access);
  await sql`CREATE DATABASE ${sql.id(SCHEMA)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`.execute(root);
  await sql`CREATE DATABASE ${sql.id(ENGAGEMENT_SCHEMA)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`.execute(root);
  await root.destroy();
  const services = fileURLToPath(new URL('../../', import.meta.url));
  await applyPending(access, SCHEMA, (await loadDomainMigrations(services, 'payments')).filter((m) => m.space === 'tenant'));
  await applyPending(access, ENGAGEMENT_SCHEMA, (await loadDomainMigrations(services, 'engagement')).filter((m) => m.space === 'tenant'));
  db = openMigrationDb(access, SCHEMA) as never;
  engagementDb = openMigrationDb(access, ENGAGEMENT_SCHEMA) as never;
  engagementSpaces = { global: undefined as never, tenant: () => engagementDb as never, destroy: async () => undefined };
  amqpConn = await connect(rabbit.getAmqpUrl());
  ch = await amqpConn.createConfirmChannel();
  for (const t of [paymentsTopology, paymentApprovedTopology, expiringSoonTopology, paymentRequestTopology]) {
    await assertTopology(ch, t);
  }
}, 180_000);

afterAll(async () => {
  await ch?.close().catch(() => undefined);
  await amqpConn?.close().catch(() => undefined);
  await db?.destroy();
  await engagementDb?.destroy();
  await Promise.all([mysql?.stop(), rabbit?.stop()]);
});

const waitFor = async (fn: () => Promise<boolean>, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timeout aguardando consumidor RabbitMQ');
};

async function eventOf(eventType: string, key: string, id: string): Promise<Envelope> {
  const rows = await db.selectFrom('payments_outbox').select(['event_id', 'exchange', 'headers', 'payload']).where('event_type', '=', eventType).execute();
  const parse = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v) as Record<string, unknown>;
  const row = rows.find((r) => (parse(r.payload).data as Record<string, unknown> | undefined)?.[key] === id);
  if (!row) throw new Error(`sem ${eventType} com data.${key}`);
  const env = envelopeSchema.parse(parse(row.payload)) as Envelope;
  expect(row).toMatchObject({ event_id: env.event_id, exchange: 'payments.events' });
  expect(parse(row.headers)).toMatchObject({ 'x-tenant-id': TENANT_ID });
  return env;
}

const pay = (appointmentId: string) =>
  recordOnSitePayment(db, {
    tenantId: TENANT_ID,
    appointmentId,
    idempotencyKey: randomUUID(),
    method: 'on_site_card_terminal',
    amountCents: 8_000n,
    actor,
    now: NOW,
  });

describe('eventos de pagamentos no envelope comum', () => {
  it('pagamento no local publica on_site_recorded, sem se passar por pagamento aprovado online', async () => {
    const appointmentId = randomUUID();
    const p = await pay(appointmentId);

    expect(await eventOf('payments.payment.on_site_recorded.v1', 'payment_id', p.payment_id)).toMatchObject({
      version: 1,
      tenant_id: TENANT_ID,
      occurred_at: NOW.toISOString(),
      actor: { type: 'user', id: actor.id },
      correlation_id: actor.correlationId,
      data: { payment_id: p.payment_id, appointment_id: appointmentId, method: 'on_site_card_terminal', amount_cents: 8_000 },
    });
    await expect(eventOf('payments.payment.approved.v1', 'payment_id', p.payment_id)).rejects.toThrow(/sem payments/);
  });

  it('a anulação publica voided com o mesmo pagamento e agendamento', async () => {
    const appointmentId = randomUUID();
    const p = await pay(appointmentId);
    await voidOnSitePayment(db, { tenantId: TENANT_ID, paymentId: p.payment_id, actor, now: NOW });

    expect((await eventOf('payments.payment.voided.v1', 'payment_id', p.payment_id)).data).toMatchObject({
      appointment_id: appointmentId,
      method: 'on_site_card_terminal',
      amount_cents: 8_000,
      voided_at: NOW.toISOString(),
      voided_by_role: 'receptionist',
    });
  });

  it('sessões a vencer publicam expiring_soon', async () => {
    const consumerId = randomUUID();
    const expiresAt = new Date(NOW.getTime() + 5 * 86_400_000);
    const { account_id: accountId } = await creditPackage(db, {
      consumerId,
      businessId: randomUUID(),
      packageVersionId: randomUUID(),
      sessions: 3,
      scopeBranchId: null,
      expiresAt,
      purchasePaymentId: `pay_${randomUUID()}`,
      now: NOW,
    });
    expect(await notifyExpiringSoon(db, { tenantId: TENANT_ID, now: NOW })).toBe(1);

    expect(await eventOf('payments.balance.expiring_soon.v1', 'account_id', accountId)).toMatchObject({
      actor: { type: 'system' },
      data: { account_id: accountId, consumer_id: consumerId, remaining: 3, expires_at: expiresAt.toISOString() },
    });
  });

  it('pedido de pagamento presencial publica payment_request.created no envelope comum (R5)', async () => {
    const appointmentId = randomUUID();
    const created = await createPaymentRequest(db, {
      tenantId: TENANT_ID,
      appointmentId,
      consumerId: randomUUID(),
      kind: 'remainder',
      amountCents: 6_500n,
      actor,
      now: NOW,
    });

    expect(await eventOf('payments.payment_request.created.v1', 'request_id', created.request_id)).toMatchObject({
      version: 1,
      tenant_id: TENANT_ID,
      occurred_at: NOW.toISOString(),
      actor: { type: 'user', id: actor.id },
      correlation_id: actor.correlationId,
      data: {
        request_id: created.request_id,
        appointment_id: appointmentId,
        kind: 'remainder',
        amount_cents: 6_500,
        pay_path: created.pay_path,
      },
    });
  });

  it('relay e consumidores reais no RabbitMQ aceitam os quatro eventos sem cair na DLQ', async () => {
    // Drena mensagens pendentes de testes anteriores neste mesmo schema antes de exercitar o fluxo completo.
    await relayOnce(db, 'payments', amqpPublisher(ch));
    for (const q of [paymentsTopology.queue, paymentApprovedTopology.queue, expiringSoonTopology.queue, paymentRequestTopology.queue]) {
      await ch.purgeQueue(q);
    }

    const errors: unknown[] = [];
    const seenExpiring: Envelope[] = [];
    const seenRequests: Envelope[] = [];

    const engTag = await consume(
      ch,
      paymentsTopology,
      async (env) => {
        await applyPaymentEvent(engagementSpaces, env);
      },
      { maxAttempts: 1, onError: (err) => errors.push(err) },
    );
    const expTag = await consume(
      ch,
      expiringSoonTopology,
      async (env) => {
        seenExpiring.push(env);
      },
      { maxAttempts: 1, onError: (err) => errors.push(err) },
    );
    const reqTag = await consume(
      ch,
      paymentRequestTopology,
      async (env) => {
        seenRequests.push(env);
      },
      { maxAttempts: 1, onError: (err) => errors.push(err) },
    );

    try {
      const apptRecorded = randomUUID();
      const apptVoided = randomUUID();
      const pRecorded = await pay(apptRecorded);
      const pVoided = await pay(apptVoided);
      await voidOnSitePayment(db, { tenantId: TENANT_ID, paymentId: pVoided.payment_id, actor, now: NOW });

      const consumerId = randomUUID();
      const expiresAt = new Date(NOW.getTime() + 4 * 86_400_000);
      const { account_id: accountId } = await creditPackage(db, {
        consumerId,
        businessId: randomUUID(),
        packageVersionId: randomUUID(),
        sessions: 2,
        scopeBranchId: null,
        expiresAt,
        purchasePaymentId: `pay_${randomUUID()}`,
        now: NOW,
      });
      await notifyExpiringSoon(db, { tenantId: TENANT_ID, now: NOW });

      const reqAppt = randomUUID();
      const reqCreated = await createPaymentRequest(db, {
        tenantId: TENANT_ID,
        appointmentId: reqAppt,
        consumerId,
        kind: 'difference',
        amountCents: 3_500n,
        actor,
        now: NOW,
      });

      const published = await relayOnce(db, 'payments', amqpPublisher(ch));
      expect(published).toBeGreaterThanOrEqual(5);

      await waitFor(async () => {
        const recRow = await engagementDb.selectFrom('engagement_on_site_payment').select(['payment_id', 'voided']).where('appointment_id', '=', uuidToBin(apptRecorded)).executeTakeFirst();
        const voidRow = await engagementDb.selectFrom('engagement_on_site_payment').select(['payment_id', 'voided']).where('appointment_id', '=', uuidToBin(apptVoided)).executeTakeFirst();
        return Boolean(
          recRow?.payment_id === pRecorded.payment_id &&
            Number(recRow.voided) === 0 &&
            voidRow?.payment_id === pVoided.payment_id &&
            Number(voidRow.voided) === 1 &&
            seenExpiring.length >= 1 &&
            seenRequests.length >= 1,
        );
      });

      expect(errors).toEqual([]);
      expect(seenExpiring.some((e) => (e.data as Record<string, unknown>).account_id === accountId)).toBe(true);
      expect(seenRequests.some((e) => (e.data as Record<string, unknown>).request_id === reqCreated.request_id)).toBe(true);

      // Nenhum pagamento no local entra na fila de sinal aprovado da agenda (009).
      expect((await ch.checkQueue(paymentApprovedTopology.queue)).messageCount).toBe(0);
      // Nenhuma mensagem cai na DLQ de nenhum consumidor.
      for (const t of [paymentsTopology, paymentApprovedTopology, expiringSoonTopology, paymentRequestTopology]) {
        expect((await ch.checkQueue(t.dlq)).messageCount, `DLQ ${t.dlq} deve ficar vazia`).toBe(0);
      }
    } finally {
      await Promise.all([ch.cancel(engTag), ch.cancel(expTag), ch.cancel(reqTag)]);
    }
  });
});

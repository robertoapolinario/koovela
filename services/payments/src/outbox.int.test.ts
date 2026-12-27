import { randomUUID } from 'node:crypto';
import { applyPending, db as openMigrationDb, loadDomainMigrations, type DbAccess } from '@koovela/migrations';
import { envelopeSchema, type Envelope } from '@koovela/platform-outbox';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notifyExpiringSoon } from './balances/expiring-soon-job.ts';
import { creditPackage } from './balances/ledger.ts';
import { recordOnSitePayment, voidOnSitePayment, type OnSiteActor } from './on-site/on-site.ts';

/**
 * Eventos gravados no outbox passam pelo mesmo esquema estrito que os consumidores aplicam (CONST IX);
 * fora dele a mensagem vai direto para a DLQ.
 */
const SCHEMA = 't_0190f0a12b3c7d4e8f506a7b8c9d0e03';
const TENANT_ID = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e03';
const NOW = new Date('2026-12-10T12:00:00.000Z');
const actor: OnSiteActor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'receptionist',
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;

beforeAll(async () => {
  mysql = await startMysql();
  const access: DbAccess = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = openMigrationDb(access);
  await sql`CREATE DATABASE ${sql.id(SCHEMA)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`.execute(root);
  await root.destroy();
  const services = fileURLToPath(new URL('../../', import.meta.url));
  await applyPending(access, SCHEMA, (await loadDomainMigrations(services, 'payments')).filter((m) => m.space === 'tenant'));
  db = openMigrationDb(access, SCHEMA) as never;
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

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
});

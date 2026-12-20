import { createHmac, randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { schemaNameFor } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import Fastify from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as up0001 } from '../../migrations/0001_tenant.ts';
import { up as up0002 } from '../../migrations/0002_saved_card.ts';
import { up as up0003 } from '../../migrations/0003_platform.ts';
import { up as up0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as up0005 } from '../../migrations/0005_relax_split_part_checks.ts';
import { up as up0006 } from '../../migrations/0006_checkout_tenant.ts';
import { up as up0007 } from '../../migrations/0007_saved_cards_and_attempts.ts';
import { up as up0008 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as up0009 } from '../../migrations/0009_on_site_and_payment_requests.ts';
import { up as up0010 } from '../../migrations/0010_us6_refunds_chargebacks.ts';
import { up as up0011 } from '../../migrations/0011_drop_unused_balance_tables.ts';
import { up as up0012 } from '../../migrations/0012_balance_ledger.ts';
import { up as up0013 } from '../../migrations/0013_saved_card_consumer_ref.ts';
import { up as up0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { up as up0015 } from '../../migrations/0015_payment_branch.ts';
import { up as up0016 } from '../../migrations/0016_reconciliation_issue_details.ts';
import { up as up0017 } from '../../migrations/0017_payee_owner_id.ts';
import { up as up0018 } from '../../migrations/0018_payment_split_context.ts';
import { up as up0019 } from '../../migrations/0019_package_purchase.ts';
import { up as up0020 } from '../../migrations/0020_converge_expand.ts';
import { payAppointment } from '../checkout/checkout.ts';
import { createPaymentWebhookEventHandler, registerWebhookRoutes } from '../http/webhooks.ts';
import { paymentsPlugin } from '../index.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { createKyselyIdempotencyStore, createKyselyWebhookStore } from './kysely-stores.ts';
import { IdempotencyConflictError, receivePspWebhook, withIdempotency } from './receiver.ts';

const TENANT_ID = '01900000-0000-7000-8000-0000000000c1';
const TENANT_SCHEMA = schemaNameFor(TENANT_ID);
const SECRET = 'whsec-mysql-real';

const actor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'owner' as const,
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tenantDb: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;
let businessId: string;

beforeAll(async () => {
  mysql = await startMysql();
  const conn = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = openMigrationDb(conn);
  await sql.raw(`CREATE DATABASE IF NOT EXISTS \`${TENANT_SCHEMA}\``).execute(root);
  await sql.raw('CREATE DATABASE IF NOT EXISTS koovela_platform_wh_test').execute(root);
  await root.destroy();

  tenantDb = openMigrationDb(conn, TENANT_SCHEMA, 5) as never;
  for (const up of [
    up0001,
    up0004,
    up0005,
    up0006,
    up0008,
    up0009,
    up0010,
    up0011,
    up0012,
    up0014,
    up0015,
    up0016,
    up0017,
    up0018,
    up0019,
    up0020,
  ]) {
    await up(tenantDb);
  }

  platformDb = openMigrationDb(conn, 'koovela_platform_wh_test', 5) as never;
  for (const up of [up0002, up0003, up0007, up0013]) {
    await up(platformDb);
  }

  businessId = randomUUID();
  const provider = new FakePaymentProvider();
  const payee = await registerPayee(tenantDb, provider, {
    tenantId: TENANT_ID,
    level: 'business',
    ownerRef: businessId,
    holderKind: 'pj',
    holderName: 'Salão Webhook LTDA',
    holderDocument: '12345678000199',
    bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
    actor,
  });
  await applyPayeeWebhookState(tenantDb, {
    tenantId: TENANT_ID,
    pspRecipientRef: payee.psp_recipient_ref,
    state: 'active',
    correlationId: randomUUID(),
  });
}, 120_000);

afterAll(async () => {
  await tenantDb?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

describe('T007/T076/T084 — idempotência e webhooks persistidos no MySQL real', () => {
  it('3× mesmo webhook = 1 efeito em payments_psp_event, journal e outbox; evento approved após refunded não reabre', async () => {
    const provider = new FakePaymentProvider();
    const pix = await payAppointment(
      { tenantDb, platformDb, provider },
      {
        tenantId: TENANT_ID,
        appointmentId: randomUUID(),
        businessId,
        consumerId: randomUUID(),
        idempotencyKey: `idem_wh3_${randomUUID()}`,
        amountCents: 12_000n,
        method: 'pix',
        correlationId: randomUUID(),
      },
    );

    const store = createKyselyWebhookStore(tenantDb);
    const onEvent = createPaymentWebhookEventHandler({
      tenantDb,
      provider,
      resolveTenantId: () => TENANT_ID,
    });
    const eventId = `evt_dup_${randomUUID()}`;
    const rawBody = JSON.stringify({
      id: eventId,
      type: 'payment.approved',
      occurredAt: '2026-12-18T12:00:00.000Z',
      payload: { pspPaymentRef: pix.psp_payment_ref, pspFeeCents: 150 },
    });
    const sig = createHmac('sha256', SECRET).update(rawBody).digest('hex');

    const r1 = await receivePspWebhook({ provider, store, rawBody, signature: sig, secret: SECRET, onEvent });
    const r2 = await receivePspWebhook({ provider, store, rawBody, signature: sig, secret: SECRET, onEvent });
    const r3 = await receivePspWebhook({ provider, store, rawBody, signature: sig, secret: SECRET, onEvent });
    expect([r1.deduplicated, r2.deduplicated, r3.deduplicated]).toEqual([false, true, true]);

    const pspEvents = await tenantDb
      .selectFrom('payments_psp_event')
      .select(['psp_event_id'])
      .where('psp_event_id', '=', eventId)
      .execute();
    expect(pspEvents).toHaveLength(1);

    const journals = await tenantDb
      .selectFrom('payments_journal')
      .select(['id'])
      .where('reference_id', '=', pix.payment_id)
      .execute();
    expect(journals).toHaveLength(1);

    const approvedOutbox = (
      await tenantDb
        .selectFrom('payments_outbox')
        .select(['payload'])
        .where('event_type', '=', 'payments.payment.approved.v1')
        .execute()
    ).filter((r) => {
      const p = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
      return p.data?.payment_id === pix.payment_id;
    });
    expect(approvedOutbox).toHaveLength(1);

    // Out-of-order: payment already refunded, a later `payment.approved` with a NEW event ID must NOT reopen it.
    await tenantDb
      .updateTable('payments_payment')
      .set({ state: 'refunded', last_psp_event_at: new Date('2026-12-18T12:05:00.000Z') })
      .where('id', '=', pix.payment_id)
      .execute();

    const lateBody = JSON.stringify({
      id: `evt_ooo_${randomUUID()}`,
      type: 'payment.approved',
      occurredAt: '2026-12-18T12:02:00.000Z',
      payload: { pspPaymentRef: pix.psp_payment_ref },
    });
    const lateSig = createHmac('sha256', SECRET).update(lateBody).digest('hex');
    await receivePspWebhook({ provider, store, rawBody: lateBody, signature: lateSig, secret: SECRET, onEvent });

    const after = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', pix.payment_id)
      .executeTakeFirstOrThrow();
    expect(after.state).toBe('refunded');
  });

  it('createKyselyIdempotencyStore faz replay para mesma chave/payload e rejeita conflito no MySQL', async () => {
    const store = createKyselyIdempotencyStore(tenantDb);
    const key = `idem_mysql_${randomUUID()}`;
    let calls = 0;

    const first = await withIdempotency(store, key, { amount: 5000 }, async () => {
      calls += 1;
      return { status: 201, body: { payment_id: 'pay_first' } };
    });
    const second = await withIdempotency(store, key, { amount: 5000 }, async () => {
      calls += 1;
      return { status: 201, body: { payment_id: 'pay_second' } };
    });
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.body).toEqual({ payment_id: 'pay_first' });
    expect(calls).toBe(1);

    await expect(
      withIdempotency(store, key, { amount: 9999 }, async () => ({ status: 201, body: {} })),
    ).rejects.toThrow(IdempotencyConflictError);
  });

  it('paymentsPlugin deduplica webhook via payments_psp_event entre duas instâncias distintas (sem Set em memória)', async () => {
    const provider = new FakePaymentProvider();
    const pix = await payAppointment(
      { tenantDb, platformDb, provider },
      {
        tenantId: TENANT_ID,
        appointmentId: randomUUID(),
        businessId,
        consumerId: randomUUID(),
        idempotencyKey: `idem_restart_${randomUUID()}`,
        amountCents: 6_000n,
        method: 'pix',
        correlationId: randomUUID(),
      },
    );

    const payload = {
      id: `evt_persist_${randomUUID()}`,
      type: 'payment.approved',
      occurredAt: '2026-12-18T13:00:00.000Z',
      payload: { tenantId: TENANT_ID, pspPaymentRef: pix.psp_payment_ref },
    };
    const sig = createHmac('sha256', SECRET).update(JSON.stringify(payload)).digest('hex');

    // Instance 1 processes the webhook and persists to payments_psp_event.
    const app1 = Fastify();
    await app1.register(paymentsPlugin, {
      platformDb,
      tenantDb: (tid) => (tid === TENANT_ID ? tenantDb : (() => { throw new Error('unexpected tenant'); })()),
      provider,
      webhookSecret: () => SECRET,
    });
    const r1 = await app1.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: { 'x-psp-signature': sig },
      payload,
    });
    expect(r1.statusCode).toBe(200);
    expect(r1.json().deduplicated).toBe(false);
    await app1.close();

    // Brand-new Instance 2 (empty memory) must deduplicate via MySQL `payments_psp_event`.
    const app2 = Fastify();
    await app2.register(paymentsPlugin, {
      platformDb,
      tenantDb: (tid) => (tid === TENANT_ID ? tenantDb : (() => { throw new Error('unexpected tenant'); })()),
      provider,
      webhookSecret: () => SECRET,
    });
    const r2 = await app2.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: { 'x-psp-signature': sig },
      payload,
    });
    expect(r2.statusCode).toBe(200);
    expect(r2.json().deduplicated).toBe(true);
    await app2.close();

    // Direct registerWebhookRoutes check for compatibility (HTTP 200).
    const app3 = Fastify();
    registerWebhookRoutes(app3, {
      provider,
      store: createKyselyWebhookStore(tenantDb),
      webhookSecret: () => SECRET,
    });
    const r3 = await app3.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: { 'x-psp-signature': sig },
      payload,
    });
    expect(r3.statusCode).toBe(200);
    expect(r3.json().deduplicated).toBe(true);
    await app3.close();
  });
});

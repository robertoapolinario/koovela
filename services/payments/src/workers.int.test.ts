import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { money } from '@koovela/platform-money';
import type { Publisher } from '@koovela/platform-outbox';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { schemaNameFor } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as up0001 } from '../migrations/0001_tenant.ts';
import { up as up0002 } from '../migrations/0002_saved_card.ts';
import { up as up0003 } from '../migrations/0003_platform.ts';
import { up as up0004 } from '../migrations/0004_outbox_columns.ts';
import { up as up0005 } from '../migrations/0005_relax_split_part_checks.ts';
import { up as up0006 } from '../migrations/0006_checkout_tenant.ts';
import { up as up0007 } from '../migrations/0007_saved_cards_and_attempts.ts';
import { up as up0008 } from '../migrations/0008_relax_checkout_checks.ts';
import { up as up0009 } from '../migrations/0009_on_site_and_payment_requests.ts';
import { up as up0010 } from '../migrations/0010_us6_refunds_chargebacks.ts';
import { up as up0011 } from '../migrations/0011_drop_unused_balance_tables.ts';
import { up as up0012 } from '../migrations/0012_balance_ledger.ts';
import { up as up0013 } from '../migrations/0013_saved_card_consumer_ref.ts';
import { up as up0014 } from '../migrations/0014_payment_appointment_ref.ts';
import { up as up0015 } from '../migrations/0015_payment_branch.ts';
import { up as up0016 } from '../migrations/0016_reconciliation_issue_details.ts';
import { up as up0017 } from '../migrations/0017_payee_owner_id.ts';
import { up as up0018 } from '../migrations/0018_payment_split_context.ts';
import { up as up0019 } from '../migrations/0019_package_purchase.ts';
import { up as up0020 } from '../migrations/0020_converge_expand.ts';
import { saveCard } from './checkout/cards.ts';
import { applyPayeeWebhookState, registerPayee } from './payees/payees.ts';
import {
  appointmentCancelledConsumer,
  fraudActionConsumer,
  paymentsTenantOutboxRelay,
  policyFeeConsumer,
  reconcileUnknownPaymentsJob,
  resolveWorkerProvider,
} from './workers.ts';

const TENANT_ID = '01900000-0000-7000-8000-0000000000f7';
const TENANT_SCHEMA = schemaNameFor(TENANT_ID);

const ownerActor = {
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

function segId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

beforeAll(async () => {
  mysql = await startMysql();
  const conn = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = openMigrationDb(conn);
  await sql`CREATE DATABASE IF NOT EXISTS ${sql.id(TENANT_SCHEMA)}`.execute(root);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_workers_platform').execute(root);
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

  platformDb = openMigrationDb(conn, 'test_workers_platform', 5) as never;
  for (const up of [up0002, up0003, up0007, up0013]) {
    await up(platformDb);
  }
}, 120_000);

afterAll(async () => {
  await tenantDb?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

const spaces = () => ({
  platform: platformDb,
  tenant: (id: string) => {
    if (id !== TENANT_ID) throw new Error(`unexpected tenant ${id}`);
    return tenantDb;
  },
  destroy: async () => undefined,
});

async function seedApprovedDeposit(appointmentId: string, amountCents: bigint, provider: FakePaymentProvider) {
  const paymentId = segId('pay');
  const psp = await provider.createPayment({
    idempotencyKey: `idem_${paymentId}`,
    amountCents: money(amountCents),
    method: 'credit_card',
    cardToken: 'tok_ok',
    splits: [],
  });
  await tenantDb
    .insertInto('payments_payment')
    .values({
      id: paymentId,
      appointment_id: null,
      appointment_ref: appointmentId,
      consumer_id: randomUUID(),
      kind: 'deposit',
      method: 'card',
      state: 'approved',
      amount_cents: amountCents.toString(),
      psp_fee_cents: '0',
      idempotency_key: `idem_${paymentId}`,
      psp_payment_ref: psp.pspPaymentRef,
      last_psp_event_at: new Date(),
    })
    .execute();
  return { paymentId, pspRef: psp.pspPaymentRef };
}

describe('workers do domínio payments (T040/T041/T067/T070)', () => {
  it('paymentsTenantOutboxRelay drena payments_audit_outbox legado e publica via relayOnce', async () => {
    const legacyAuditId = segId('aud');
    await tenantDb
      .insertInto('payments_audit_outbox')
      .values({
        id: legacyAuditId,
        payload: JSON.stringify({
          tenant_id: TENANT_ID,
          action: 'payments.legacy.test',
        }),
        published_at: null,
      })
      .execute();

    const regularEventId = randomUUID();
    await tenantDb
      .insertInto('payments_outbox')
      .values({
        event_id: regularEventId,
        event_type: 'payments.test.ping.v1',
        exchange: 'payments.events',
        routing_key: 'payments.test.ping.v1',
        payload: JSON.stringify({ event_id: regularEventId, event_type: 'payments.test.ping.v1' }),
        headers: JSON.stringify({ 'x-tenant-id': TENANT_ID }),
      })
      .execute();

    const published: Array<{ exchange: string; routingKey: string; payload: string }> = [];
    const publisher: Publisher = {
      publish: async (exchange, routingKey, payload) => {
        published.push({ exchange, routingKey, payload: payload.toString('utf8') });
      },
    };

    const relay = paymentsTenantOutboxRelay({ spaces });
    const count = await relay(platformDb, publisher);
    expect(count).toBeGreaterThanOrEqual(2);

    expect(published.some((p) => p.exchange === 'audit.records' && p.routingKey === 'audit.record.appended.v1')).toBe(true);
    expect(published.some((p) => p.exchange === 'payments.events' && p.routingKey === 'payments.test.ping.v1')).toBe(true);

    const legacyAfter = await tenantDb
      .selectFrom('payments_audit_outbox')
      .select(['published_at'])
      .where('id', '=', legacyAuditId)
      .executeTakeFirstOrThrow();
    expect(legacyAfter.published_at).not.toBeNull();
  });

  it('policyFeeConsumer processa scheduling.policy_fee.changed.v1 (record_only)', async () => {
    const provider = new FakePaymentProvider();
    const consumer = policyFeeConsumer({ spaces, provider: () => provider });
    const apptId = randomUUID();
    const feeId = randomUUID();

    const res = await consumer.handle(platformDb, {
      event_id: randomUUID(),
      event_type: 'scheduling.policy_fee.changed.v1',
      version: 1,
      tenant_id: TENANT_ID,
      occurred_at: new Date().toISOString(),
      actor: { id: 'scheduling', type: 'system' },
      correlation_id: randomUUID(),
      data: {
        fee_id: feeId,
        appointment_id: apptId,
        kind: 'late_cancel',
        state: 'applied',
        amount: { amount_cents: 2_500, currency: 'BRL' },
        form: 'record_only',
      },
    });
    expect(res).toMatchObject({ action: 'recorded_only' });
  });

  it('appointmentCancelledConsumer: adia cancelamento sem sinal gratuito e estorna gratuito/negócio', async () => {
    const provider = new FakePaymentProvider();
    const consumer = appointmentCancelledConsumer({ spaces, provider: () => provider });

    // 1. Consumer cancel WITHOUT free-cancel signal -> deferred_to_policy_fee (zero refund).
    const apptDeferred = randomUUID();
    await seedApprovedDeposit(apptDeferred, 5_000n, provider);
    const resDeferred = await consumer.handle(platformDb, {
      event_id: randomUUID(),
      event_type: 'scheduling.appointment.cancelled_by_consumer.v1',
      version: 1,
      tenant_id: TENANT_ID,
      occurred_at: new Date().toISOString(),
      actor: { id: 'consumer-1', type: 'user' },
      correlation_id: randomUUID(),
      data: { appointment_id: apptDeferred },
    });
    expect(resDeferred).toBe('deferred_to_policy_fee');

    // 2. Consumer cancel WITH free_cancel: true -> refunds 100%.
    const apptFree = randomUUID();
    const depFree = await seedApprovedDeposit(apptFree, 4_000n, provider);
    await consumer.handle(platformDb, {
      event_id: randomUUID(),
      event_type: 'scheduling.appointment.cancelled_by_consumer.v1',
      version: 1,
      tenant_id: TENANT_ID,
      occurred_at: new Date().toISOString(),
      actor: { id: 'consumer-2', type: 'user' },
      correlation_id: randomUUID(),
      data: { appointment_id: apptFree, free_cancel: true },
    });
    const freePayRow = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', depFree.paymentId)
      .executeTakeFirstOrThrow();
    expect(freePayRow.state).toBe('refunded');

    // 3. Business cancel -> always refunds 100%.
    const apptBiz = randomUUID();
    const depBiz = await seedApprovedDeposit(apptBiz, 6_000n, provider);
    await consumer.handle(platformDb, {
      event_id: randomUUID(),
      event_type: 'scheduling.appointment.cancelled_by_business.v1',
      version: 1,
      tenant_id: TENANT_ID,
      occurred_at: new Date().toISOString(),
      actor: { id: 'owner-1', type: 'user' },
      correlation_id: randomUUID(),
      data: { appointment_id: apptBiz },
    });
    const bizPayRow = await tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', depBiz.paymentId)
      .executeTakeFirstOrThrow();
    expect(bizPayRow.state).toBe('refunded');
  });

  it('fraudActionConsumer aplica hold_payouts/reverted e block_payment_method', async () => {
    const provider = new FakePaymentProvider();
    const consumer = fraudActionConsumer({ spaces });
    const businessId = randomUUID();

    const payee = await registerPayee(tenantDb, provider, {
      tenantId: TENANT_ID,
      level: 'business',
      ownerRef: businessId,
      holderKind: 'pj',
      holderName: 'Salão Antifraude LTDA',
      holderDocument: '12345678000199',
      bankAccount: { bank_code: '001', branch: '0001', account: '77777', type: 'checking' },
      actor: ownerActor,
    });
    await applyPayeeWebhookState(tenantDb, {
      tenantId: TENANT_ID,
      pspRecipientRef: payee.psp_recipient_ref,
      state: 'active',
      correlationId: randomUUID(),
    });

    await consumer.handle(platformDb, {
      event_id: randomUUID(),
      event_type: 'backoffice.fraud_action.changed.v1',
      version: 1,
      tenant_id: TENANT_ID,
      occurred_at: new Date().toISOString(),
      actor: { id: 'backoffice', type: 'system' },
      correlation_id: randomUUID(),
      data: {
        action_id: randomUUID(),
        action_type: 'hold_payouts',
        status: 'active',
        target_id: businessId,
      },
    });
    const heldRow = await tenantDb
      .selectFrom('payments_payee')
      .select(['state'])
      .where('id', '=', payee.payee_id)
      .executeTakeFirstOrThrow();
    expect(heldRow.state).toBe('payouts_held');

    await consumer.handle(platformDb, {
      event_id: randomUUID(),
      event_type: 'backoffice.fraud_action.reverted.v1',
      version: 1,
      tenant_id: TENANT_ID,
      occurred_at: new Date().toISOString(),
      actor: { id: 'backoffice', type: 'system' },
      correlation_id: randomUUID(),
      data: {
        action_id: randomUUID(),
        action_type: 'hold_payouts',
        status: 'reverted',
        target_id: businessId,
        previous_payee_state: 'active',
      },
    });
    const restoredRow = await tenantDb
      .selectFrom('payments_payee')
      .select(['state'])
      .where('id', '=', payee.payee_id)
      .executeTakeFirstOrThrow();
    expect(restoredRow.state).toBe('active');

    const card = await saveCard(platformDb, {
      consumerId: randomUUID(),
      pspCardToken: 'tok_fraud_block_1',
      brand: 'visa',
      last4: '4321',
      expMonth: 12,
      expYear: 2032,
    });
    await consumer.handle(platformDb, {
      event_id: randomUUID(),
      event_type: 'backoffice.fraud_action.applied.v1',
      version: 1,
      tenant_id: TENANT_ID,
      occurred_at: new Date().toISOString(),
      actor: { id: 'backoffice', type: 'system' },
      correlation_id: randomUUID(),
      data: {
        action_id: randomUUID(),
        action_type: 'block_payment_method',
        status: 'active',
        target_id: card.card_id,
      },
    });
    const blockedCard = await platformDb
      .selectFrom('payments_saved_card')
      .select(['blocked_at'])
      .where('id', '=', card.card_id)
      .executeTakeFirstOrThrow();
    expect(blockedCard.blocked_at).not.toBeNull();
  });

  it('resolveWorkerProvider e consumidores não instanciam FakePaymentProvider fora de local/test', async () => {
    const prevEnv = process.env.KOOVELA_ENV;
    try {
      process.env.KOOVELA_ENV = 'production';
      expect(resolveWorkerProvider()).toBeNull();

      const policy = policyFeeConsumer({ spaces });
      await expect(
        policy.handle(platformDb, {
          event_id: randomUUID(),
          event_type: 'scheduling.policy_fee.changed.v1',
          version: 1,
          tenant_id: TENANT_ID,
          occurred_at: new Date().toISOString(),
          actor: { id: 'scheduling', type: 'system' },
          correlation_id: randomUUID(),
          data: {
            fee_id: randomUUID(),
            appointment_id: randomUUID(),
            kind: 'late_cancel',
            state: 'applied',
            amount: { amount_cents: 1_000, currency: 'BRL' },
            form: 'record_only',
          },
        }),
      ).rejects.toThrow('payments.psp_provider_not_configured');

      const job = reconcileUnknownPaymentsJob({ spaces });
      expect(await job.run(platformDb)).toBe(0);
    } finally {
      if (prevEnv === undefined) delete process.env.KOOVELA_ENV;
      else process.env.KOOVELA_ENV = prevEnv;
    }
  });
});

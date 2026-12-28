import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { money } from '@koovela/platform-money';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { schemaNameFor } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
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
import { up as up0024 } from '../../migrations/0024_outbox_id_default.ts';
import { appointmentCancelledConsumer } from '../workers.ts';

const TENANT_ID = '01900000-0000-7000-8000-0000000000f8';
const TENANT_SCHEMA = schemaNameFor(TENANT_ID);

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tenantDb: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;

beforeAll(async () => {
  mysql = await startMysql();
  const conn = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = openMigrationDb(conn);
  await sql`CREATE DATABASE IF NOT EXISTS ${sql.id(TENANT_SCHEMA)}`.execute(root);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_free_cancel_platform').execute(root);
  await root.destroy();

  tenantDb = openMigrationDb(conn, TENANT_SCHEMA, 5) as never;
  for (const up of [
    up0001, up0004, up0005, up0006, up0008, up0009, up0010, up0011,
    up0012, up0014, up0015, up0016, up0017, up0018, up0019, up0020, up0024,
  ]) {
    await up(tenantDb);
  }

  platformDb = openMigrationDb(conn, 'test_free_cancel_platform', 5) as never;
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

function segId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

async function seedDeposit(appointmentId: string, amountCents: bigint, provider: FakePaymentProvider) {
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
  return { paymentId };
}

describe('appointmentCancelledConsumer: estorno idempotente do sinal com free_cancel', () => {
  it('free_cancel: true repetido duas vezes gera exatamente um estorno integral', async () => {
    const provider = new FakePaymentProvider();
    const consumer = appointmentCancelledConsumer({ spaces, provider: () => provider });
    const apptId = randomUUID();
    const { paymentId } = await seedDeposit(apptId, 5_000n, provider);

    const envelope = {
      event_id: randomUUID(),
      event_type: 'scheduling.appointment.cancelled_by_consumer.v1',
      version: 1,
      tenant_id: TENANT_ID,
      occurred_at: new Date().toISOString(),
      actor: { id: 'consumer-1', type: 'user' as const },
      correlation_id: randomUUID(),
      data: { appointment_id: apptId, free_cancel: true },
    };

    await consumer.handle(platformDb, envelope);
    await consumer.handle(platformDb, { ...envelope, event_id: randomUUID() });

    const refunds = await tenantDb
      .selectFrom('payments_refund')
      .select(['amount_cents', 'state'])
      .where('payment_id', '=', paymentId)
      .execute();
    expect(refunds).toHaveLength(1);
    expect(BigInt(refunds[0]!.amount_cents)).toBe(5_000n);
    expect(refunds[0]!.state).toBe('settled');

    const pay = await tenantDb
      .selectFrom('payments_payment')
      .select('state')
      .where('id', '=', paymentId)
      .executeTakeFirstOrThrow();
    expect(pay.state).toBe('refunded');
  });

  it('free_cancel: false não estorna o sinal por essa regra', async () => {
    const provider = new FakePaymentProvider();
    const consumer = appointmentCancelledConsumer({ spaces, provider: () => provider });
    const apptId = randomUUID();
    const { paymentId } = await seedDeposit(apptId, 5_000n, provider);

    const res = await consumer.handle(platformDb, {
      event_id: randomUUID(),
      event_type: 'scheduling.appointment.cancelled_by_consumer.v1',
      version: 1,
      tenant_id: TENANT_ID,
      occurred_at: new Date().toISOString(),
      actor: { id: 'consumer-2', type: 'user' as const },
      correlation_id: randomUUID(),
      data: { appointment_id: apptId, free_cancel: false },
    });

    expect(res).toBe('deferred_to_policy_fee');
    const refunds = await tenantDb
      .selectFrom('payments_refund')
      .select('id')
      .where('payment_id', '=', paymentId)
      .execute();
    expect(refunds).toHaveLength(0);
  });
});

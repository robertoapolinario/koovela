import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { db as openMigrationDb } from '@koovela/migrations';
import { money } from '@koovela/platform-money';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { newId } from '@koovela/platform-outbox';
import { currentTenant } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import {
  assertIsolation,
  isolationCases,
  isolationTenants,
  runIsolationMatrix,
} from '@koovela/testing-isolation';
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
import { handleChargebackWebhookEvent } from './chargebacks/chargebacks.ts';
import { createPaymentRequest } from './checkout/payment-request.ts';
import type { AppointmentPaymentContext, SchedulingPort } from './clients/scheduling.ts';
import { registerCheckoutRoutes } from './http/checkout.ts';
import { registerFinanceRoutes } from './http/finance.ts';
import { registerOnSiteRoutes } from './http/on-site.ts';
import { registerRefundRoutes } from './http/refunds.ts';
import { registerConvergePaymentsIsolationCases } from './isolation.cases.ts';
import { applyPayeeWebhookState, registerPayee } from './payees/payees.ts';
import { buildAndPersistSplit } from './split/build.ts';

// T059/T084 — casos de isolamento para financeiro, estorno manual, checkout, chargebacks e payment-request.
const GW = 'g'.repeat(40);
const SVC = 's'.repeat(40);
const DAY = '2026-12-18';
const AT = new Date(`${DAY}T14:00:00.000Z`);

let mysql: StartedMySqlContainer;
let app: FastifyInstance;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tenantDbs = new Map<string, Kysely<any>>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;
const schedulingByTenant = new Map<string, Map<string, AppointmentPaymentContext>>();

function tenantDb(tenantId: string) {
  const db = tenantDbs.get(tenantId);
  if (!db) throw new Error(`tenant sem banco no teste: ${tenantId}`);
  return db;
}

const actor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'owner' as const,
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

function segId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

beforeAll(async () => {
  mysql = await startMysql();
  const conn = {
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  };
  const root = openMigrationDb(conn);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_payments_conv_platform').execute(root);
  const { a, b } = isolationTenants();
  for (const [i, t] of [a, b].entries()) {
    const schema = `test_payments_conv_iso_${i}`;
    await sql.raw(`CREATE DATABASE IF NOT EXISTS ${schema}`).execute(root);
    const db = openMigrationDb(conn, schema, 5) as never;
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
      await up(db);
    }
    tenantDbs.set(t.tenant_id, db);
    schedulingByTenant.set(t.tenant_id, new Map());
  }
  await root.destroy();

  platformDb = openMigrationDb(conn, 'test_payments_conv_platform', 5) as never;
  for (const up of [up0002, up0003, up0007, up0013]) {
    await up(platformDb);
  }
  // Dual-approved fee config (optional in some tests; fail-closed if table exists without active row).
  await platformDb
    .insertInto('payments_fee_config_version')
    .values({
      id: segId('fcv'),
      take_rate_bps: 500,
      booking_fee_cents: 100,
      idle_fee_bps: 0,
      valid_from: new Date('2026-01-01T00:00:00.000Z'),
      approved_by_first: segId('adm'),
      approved_by_second: segId('adm'),
    })
    .execute();

  const scheduling: SchedulingPort = {
    async getPaymentContext(tenantId, appointmentId) {
      return schedulingByTenant.get(tenantId)?.get(appointmentId) ?? null;
    },
  };

  const provider = new FakePaymentProvider();
  app = Fastify({ genReqId: () => newId() });
  registerFinanceRoutes(app, {
    tenantDb,
    gatewayToken: () => GW,
    serviceToken: () => SVC,
    scheduling,
  });
  registerRefundRoutes(app, { tenantDb, provider, gatewayToken: () => GW });
  registerOnSiteRoutes(app, {
    tenantDb,
    platformDb,
    provider,
    scheduling,
    gatewayToken: () => GW,
  });
  registerCheckoutRoutes(app, {
    tenantDb,
    platformDb,
    provider,
    scheduling,
    gatewayToken: () => GW,
  });
  await app.ready();

  registerConvergePaymentsIsolationCases({
    app,
    gatewayToken: GW,
    async seedConverge() {
      const tenantId = currentTenant() as string;
      const db = tenantDb(tenantId);
      const businessId = randomUUID();
      const branchId = randomUUID();
      const payee = await registerPayee(db, provider, {
        tenantId,
        level: 'business',
        ownerRef: businessId,
        holderKind: 'pj',
        holderName: 'Salão Isolamento LTDA',
        holderDocument: '12345678000199',
        bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
        actor,
      });
      await applyPayeeWebhookState(db, {
        tenantId,
        pspRecipientRef: payee.psp_recipient_ref,
        state: 'active',
        correlationId: randomUUID(),
      });

      // Online payment eligible for manual refund and visible in finance summary.
      const onlinePaymentId = segId('pay');
      const paidAppointmentId = randomUUID();
      await db
        .insertInto('payments_payment')
        .values({
          id: onlinePaymentId,
          appointment_ref: paidAppointmentId,
          appointment_id: null,
          consumer_id: randomUUID(),
          branch_id: branchId,
          kind: 'full',
          method: 'pix',
          state: 'approved',
          amount_cents: '10000',
          psp_fee_cents: '200',
          idempotency_key: `iso_online_${onlinePaymentId}`,
          psp_payment_ref: `psp_${onlinePaymentId}`,
          last_psp_event_at: AT,
          created_at: AT,
        })
        .execute();
      await db.transaction().execute((trx) =>
        buildAndPersistSplit(trx, {
          paymentId: onlinePaymentId,
          grossCents: money(10_000n),
          pspFeeCents: money(200n),
          feeConfigVersionId: segId('fcv'),
          takeRateBps: 500,
          bookingFeeCents: money(100n),
          businessPayeeId: payee.payee_id,
        }),
      );

      // Opened chargeback on a separate payment so the first remains refundable.
      const cbPaymentId = segId('pay');
      await db
        .insertInto('payments_payment')
        .values({
          id: cbPaymentId,
          appointment_ref: randomUUID(),
          appointment_id: null,
          consumer_id: randomUUID(),
          branch_id: branchId,
          kind: 'full',
          method: 'card',
          state: 'approved',
          amount_cents: '8000',
          psp_fee_cents: '100',
          idempotency_key: `iso_cb_${cbPaymentId}`,
          psp_payment_ref: `psp_${cbPaymentId}`,
          last_psp_event_at: AT,
          created_at: AT,
        })
        .execute();
      const cbRes = await handleChargebackWebhookEvent(
        { tenantDb: db },
        {
          tenantId,
          eventType: 'chargeback.opened',
          occurredAt: new Date(AT.getTime() + 60_000),
          correlationId: randomUUID(),
          payload: {
            pspPaymentRef: `psp_${cbPaymentId}`,
            pspChargebackRef: `chb_${cbPaymentId}`,
            amountCents: 8000,
            reasonCode: 'fraud',
          },
        },
      );

      // Payable appointment registered only inside owner tenant's scheduling context.
      const appointmentId = randomUUID();
      const appointmentConsumerId = randomUUID();
      schedulingByTenant.get(tenantId)!.set(appointmentId, {
        appointment_id: appointmentId,
        business_id: businessId,
        branch_id: branchId,
        consumer_id: appointmentConsumerId,
        state: 'PENDENTE_PAGAMENTO',
        amount_cents: 5000n,
        amount_due_cents: 5000n,
        charge_kind: 'deposit',
        currency: 'BRL',
        hold_expires_at: new Date(Date.now() + 900_000).toISOString(),
      });

      const requestConsumerId = randomUUID();
      const reqCreated = await createPaymentRequest(db, {
        tenantId,
        appointmentId: randomUUID(),
        consumerId: requestConsumerId,
        kind: 'remainder',
        amountCents: 4000n,
        actor,
      });

      return {
        financeDate: DAY,
        onlinePaymentId,
        chargebackId: cbRes.chargebackId!,
        appointmentId,
        appointmentConsumerId,
        paymentRequestId: reqCreated.request_id,
        requestConsumerId,
      };
    },
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  for (const db of tenantDbs.values()) await db.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

describe('isolamento multi-tenant convergente da spec 012 (T059/T084)', () => {
  it('financeiro, estorno manual, checkout, chargebacks e pagamento de pedido isolam tenant A de B', async () => {
    const cases = isolationCases().filter((c) => c.domain === 'payments-converge');
    assertIsolation(await runIsolationMatrix(cases));
  });
});

import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { db as openMigrationDb } from '@koovela/migrations';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { newId } from '@koovela/platform-outbox';
import { currentTenant } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { assertIsolation, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import { up as up0001 } from '../migrations/0001_tenant.ts';
import { up as up0004 } from '../migrations/0004_outbox_columns.ts';
import { up as up0005 } from '../migrations/0005_relax_split_part_checks.ts';
import { up as up0006 } from '../migrations/0006_checkout_tenant.ts';
import { up as up0008 } from '../migrations/0008_relax_checkout_checks.ts';
import { up as up0009 } from '../migrations/0009_on_site_and_payment_requests.ts';
import { up as up0010 } from '../migrations/0010_us6_refunds_chargebacks.ts';
import { up as up0011 } from '../migrations/0011_drop_unused_balance_tables.ts';
import { up as up0012 } from '../migrations/0012_balance_ledger.ts';
import { up as up0014 } from '../migrations/0014_payment_appointment_ref.ts';
import { up as up0017 } from '../migrations/0017_payee_owner_id.ts';
import { creditPackage } from './balances/ledger.ts';
import { createPaymentRequest } from './checkout/payment-request.ts';
import { registerBalanceRoutes } from './http/balances.ts';
import { registerOnSiteRoutes } from './http/on-site.ts';
import { registerPayeeRoutes } from './http/payees.ts';
import { registerPaymentsIsolationCases } from './isolation.cases.ts';
import { recordOnSitePayment } from './on-site/on-site.ts';
import { registerPayee } from './payees/payees.ts';

// T059 — suíte de isolamento multi-tenant da spec 012 (`pnpm test:isolation`; REQ-PAG-080).
const GW = 'g'.repeat(40);
const SVC = 's'.repeat(40);
let mysql: StartedMySqlContainer;
let app: FastifyInstance;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tenantDbs = new Map<string, Kysely<any>>();

const actor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'owner' as const,
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function tenantDb(tenantId: string): Kysely<any> {
  const db = tenantDbs.get(tenantId);
  if (!db) throw new Error(`tenant sem banco no teste: ${tenantId}`);
  return db;
}

beforeAll(async () => {
  mysql = await startMysql();
  const { a, b } = isolationTenants();
  for (const [i, t] of [a, b].entries()) {
    const schema = `test_payments_iso_${i}`;
    const root = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' });
    await sql.raw(`CREATE DATABASE IF NOT EXISTS ${schema}`).execute(root);
    await root.destroy();
    const db = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' }, schema, 5) as never;
    for (const up of [up0001, up0004, up0005, up0006, up0008, up0009, up0010, up0011, up0012, up0014, up0017]) await up(db);
    tenantDbs.set(t.tenant_id, db);
  }

  const provider = new FakePaymentProvider();
  app = Fastify({ genReqId: () => newId() });
  registerOnSiteRoutes(app, { tenantDb, gatewayToken: () => GW });
  registerPayeeRoutes(app, { tenantDb, provider, gatewayToken: () => GW });
  registerBalanceRoutes(app, { tenantDb, gatewayToken: () => GW, serviceToken: () => SVC });
  await app.ready();

  registerPaymentsIsolationCases({
    app,
    gatewayToken: GW,
    serviceToken: SVC,
    async seedPayments() {
      const tenantId = currentTenant() as string;
      const db = tenantDb(tenantId);
      const onSite = await recordOnSitePayment(db, {
        tenantId,
        // `payments_payment.appointment_id` ainda é CHAR(26) (0001); o alargamento para o UUID da 009 está na issue #92.
        appointmentId: newId().replaceAll('-', '').slice(0, 26),
        idempotencyKey: `iso_${newId()}`,
        method: 'on_site_cash',
        amountCents: 9_000n,
        actor,
      });
      const requestConsumerId = randomUUID();
      const request = await createPaymentRequest(db, {
        tenantId,
        appointmentId: randomUUID(),
        consumerId: requestConsumerId,
        kind: 'remainder',
        amountCents: 4_000n,
        actor,
      });
      const payee = await registerPayee(db, provider, {
        tenantId,
        level: 'business',
        ownerRef: newId().slice(-12),
        holderKind: 'pj',
        holderName: 'Salão Teste LTDA',
        holderDocument: '12345678000199',
        bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
        actor,
      });
      const balanceConsumerId = randomUUID();
      const account = await creditPackage(db, {
        consumerId: balanceConsumerId,
        businessId: randomUUID(),
        packageVersionId: randomUUID(),
        sessions: 5,
        scopeBranchId: null,
        expiresAt: null,
        purchasePaymentId: `pay_${randomUUID()}`,
      });
      return {
        onSitePaymentId: onSite.payment_id,
        paymentRequestId: request.request_id,
        requestConsumerId,
        payeeId: payee.payee_id,
        balanceAccountId: account.account_id,
        balanceConsumerId,
      };
    },
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  for (const db of tenantDbs.values()) await db.destroy();
  await mysql?.stop();
});

describe('isolamento multi-tenant da spec 012 (T059)', () => {
  it('pagamentos, pedidos de pagamento, recebedores e saldos de B respondem 404 para A; o controle B→B encontra', async () => {
    const payments = isolationCases().filter((c) => c.domain === 'payments');
    assertIsolation(await runIsolationMatrix(payments));
  });
});

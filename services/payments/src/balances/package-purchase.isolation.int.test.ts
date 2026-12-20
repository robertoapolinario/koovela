import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { currentTenant } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import {
  assertIsolation,
  isolationCases,
  isolationTenants,
  runIsolationMatrix,
} from '@koovela/testing-isolation';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { up as upTenant0001 } from '../../migrations/0001_tenant.ts';
import { up as upPlatform0002 } from '../../migrations/0002_saved_card.ts';
import { up as upPlatform0003 } from '../../migrations/0003_platform.ts';
import { up as upTenant0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as upTenant0005 } from '../../migrations/0005_relax_split_part_checks.ts';
import { up as upTenant0006 } from '../../migrations/0006_checkout_tenant.ts';
import { up as upPlatform0007 } from '../../migrations/0007_saved_cards_and_attempts.ts';
import { up as upTenant0008 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as upTenant0009 } from '../../migrations/0009_on_site_and_payment_requests.ts';
import { up as upTenant0010 } from '../../migrations/0010_us6_refunds_chargebacks.ts';
import { up as upTenant0011 } from '../../migrations/0011_drop_unused_balance_tables.ts';
import { up as upTenant0012 } from '../../migrations/0012_balance_ledger.ts';
import { up as upPlatform0013 } from '../../migrations/0013_saved_card_consumer_ref.ts';
import { up as upTenant0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { up as upTenant0015 } from '../../migrations/0015_payment_branch.ts';
import { up as upTenant0016 } from '../../migrations/0016_reconciliation_issue_details.ts';
import { up as upTenant0017 } from '../../migrations/0017_payee_owner_id.ts';
import { up as upTenant0018 } from '../../migrations/0018_payment_split_context.ts';
import { up as upTenant0019 } from '../../migrations/0019_package_purchase.ts';
import type { CatalogPackageInfo, CatalogPackagePort } from '../clients/catalog.ts';
import { approveFeeConfigVersion, proposeFeeConfigVersion } from '../fees/repository.ts';
import { paymentsPlugin } from '../index.ts';
import { registerPackagePurchaseIsolationCase } from '../isolation.cases.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';

/**
 * T056 / T078 — suíte dedicada de isolamento multi-tenant para compra online de pacotes
 * (`POST /v1/consumer/packages/{id}/payments`, `pnpm test:isolation`; REQ-PAG-080).
 * Separada de `payments.isolation.int.test.ts` para não alterar testes existentes.
 */
const GW = 'pkg-iso-gw-secret-0123456789abcdef';
const ADMIN_1 = '01950000-0000-7000-8000-0000000000d1';
const ADMIN_2 = '01950000-0000-7000-8000-0000000000d2';
const CONSUMER_1 = '01950000-0000-7000-8000-0000000000c1';
const BUSINESS_A = '01950000-0000-7000-8000-0000000000a2';
const BUSINESS_B = '01950000-0000-7000-8000-0000000000b2';

const tenantMigrations = [
  upTenant0001,
  upTenant0004,
  upTenant0005,
  upTenant0006,
  upTenant0008,
  upTenant0009,
  upTenant0010,
  upTenant0011,
  upTenant0012,
  upTenant0014,
  upTenant0015,
  upTenant0016,
  upTenant0017,
  upTenant0018,
  upTenant0019,
];

let mysql: StartedMySqlContainer;
let app: FastifyInstance;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tenantDbs = new Map<string, Kysely<any>>();
const catalogStore = new Map<string, CatalogPackageInfo>();

const catalog: CatalogPackagePort = {
  getPackageForPurchase: async (tenantId, packageId) =>
    catalogStore.get(`${tenantId}:${packageId}`) ?? null,
};

async function seedActivePayee(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  provider: FakePaymentProvider,
  tenantId: string,
  businessId: string,
): Promise<void> {
  const payee = await registerPayee(db, provider, {
    tenantId,
    level: 'business',
    ownerRef: businessId,
    holderKind: 'pj',
    holderName: 'Salao Isolamento LTDA',
    holderDocument: '11222333000181',
    bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
    actor: {
      id: ADMIN_1,
      profile: 'owner',
      ip: '127.0.0.1',
      requestId: randomUUID(),
      correlationId: randomUUID(),
    },
  });
  await applyPayeeWebhookState(db, {
    tenantId,
    pspRecipientRef: payee.psp_recipient_ref,
    state: 'active',
    correlationId: randomUUID(),
  });
}

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  });
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_pkg_iso_platform').execute(root);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_pkg_iso_a').execute(root);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_pkg_iso_b').execute(root);
  await root.destroy();

  platformDb = openMigrationDb(
    { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' },
    'test_pkg_iso_platform',
    5,
  ) as never;
  for (const up of [upPlatform0002, upPlatform0003, upPlatform0007, upPlatform0013]) {
    await up(platformDb as never);
  }

  const proposed = await proposeFeeConfigVersion(platformDb, {
    takeRateBps: 500,
    bookingFeeCents: 150n,
    idleFeeBps: 0,
    validFrom: new Date('2026-01-01T00:00:00.000Z'),
    actorId: ADMIN_1,
  });
  await approveFeeConfigVersion(platformDb, {
    versionId: proposed.id,
    approverId: ADMIN_2,
  });

  const provider = new FakePaymentProvider();
  const { a, b } = isolationTenants();
  for (const [schema, tenant, businessId] of [
    ['test_pkg_iso_a', a, BUSINESS_A],
    ['test_pkg_iso_b', b, BUSINESS_B],
  ] as const) {
    const db = openMigrationDb(
      { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' },
      schema,
      5,
    ) as never;
    for (const up of tenantMigrations) await up(db);
    await seedActivePayee(db, provider, tenant.tenant_id, businessId);
    tenantDbs.set(tenant.tenant_id, db);
  }

  app = Fastify({ genReqId: () => randomUUID() });
  await app.register(paymentsPlugin, {
    tenantDb: (tid) => {
      const db = tenantDbs.get(tid);
      if (!db) throw new Error(`missing db for tenant ${tid}`);
      return db;
    },
    platformDb,
    provider,
    catalog,
    gatewayToken: () => GW,
  });
  await app.ready();

  registerPackagePurchaseIsolationCase({
    app,
    gatewayToken: GW,
    async seedPackage() {
      const tid = currentTenant() as string;
      const businessId = tid === b.tenant_id ? BUSINESS_B : BUSINESS_A;
      const pkg: CatalogPackageInfo = {
        package_id: randomUUID(),
        package_version_id: randomUUID(),
        business_id: businessId,
        name: 'Pacote Isolamento',
        sessions: 4,
        price_cents: 18_000n,
        scope_branch_id: null,
        scope: 'all_branches',
        validity_days: 90,
        active: true,
      };
      catalogStore.set(`${tid}:${pkg.package_id}`, pkg);
      return { packageId: pkg.package_id, consumerId: CONSUMER_1 };
    },
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  for (const db of tenantDbs.values()) await db.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

describe('isolamento multi-tenant da compra de pacotes (T056/T078)', () => {
  it('POST /v1/consumer/packages/{id}/payments de B responde 404 para A; controle B→B cria 201', async () => {
    const cases = isolationCases().filter((c) => c.domain === 'payments-package-purchase');
    assertIsolation(await runIsolationMatrix(cases));
  });
});

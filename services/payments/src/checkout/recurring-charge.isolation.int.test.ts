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
import type { AppointmentPaymentContext, SchedulingPort } from '../clients/scheduling.ts';
import { approveFeeConfigVersion, proposeFeeConfigVersion } from '../fees/repository.ts';
import { paymentsPlugin } from '../index.ts';
import { registerRecurringChargeIsolationCase } from '../isolation.cases.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { saveCard } from './cards.ts';

/**
 * T088 — isolamento multi-tenant da cobrança por ocorrência de série
 * (`POST /v1/internal/payments/appointments/{id}/recurring-charge`, `pnpm test:isolation`; REQ-PAG-080).
 */
const SVC = 'rec-iso-svc-secret-0123456789abcdef';
const ADMIN_1 = '01950000-0000-7000-8000-0000000000d1';
const ADMIN_2 = '01950000-0000-7000-8000-0000000000d2';
const CONSUMER_1 = '01950000-0000-7000-8000-0000000000c1';
const BRANCH = '01950000-0000-7000-8000-0000000000b1';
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
const contexts = new Map<string, AppointmentPaymentContext>();

const scheduling: SchedulingPort = {
  getPaymentContext: async (tenantId, id) => contexts.get(`${tenantId}:${id}`) ?? null,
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
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_rec_iso_platform').execute(root);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_rec_iso_a').execute(root);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_rec_iso_b').execute(root);
  await root.destroy();

  platformDb = openMigrationDb(
    { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' },
    'test_rec_iso_platform',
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
    ['test_rec_iso_a', a, BUSINESS_A],
    ['test_rec_iso_b', b, BUSINESS_B],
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
    scheduling,
    tenancy: { isHealthBusiness: async () => false },
    serviceToken: () => SVC,
  });
  await app.ready();

  registerRecurringChargeIsolationCase({
    app,
    serviceToken: SVC,
    async seedOccurrence() {
      const tid = currentTenant() as string;
      const appointmentId = randomUUID();
      contexts.set(`${tid}:${appointmentId}`, {
        appointment_id: appointmentId,
        business_id: tid === b.tenant_id ? BUSINESS_B : BUSINESS_A,
        branch_id: BRANCH,
        consumer_id: CONSUMER_1,
        state: 'PENDENTE_PAGAMENTO',
        amount_cents: 18_000n,
        amount_due_cents: 5_000n,
        charge_kind: 'deposit',
        currency: 'BRL',
        hold_expires_at: null,
      });
      const card = await saveCard(platformDb, {
        consumerId: CONSUMER_1,
        pspCardToken: `tok_${appointmentId}`,
        brand: 'visa',
        last4: '4242',
        expMonth: 12,
        expYear: 2099,
        consentRecurring: true,
      });
      return { appointmentId, savedCardId: card.card_id };
    },
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  for (const db of tenantDbs.values()) await db.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

describe('isolamento multi-tenant da cobrança por ocorrência (T088)', () => {
  it('ocorrência de B responde 404 para A; controle B→B cria 201', async () => {
    const cases = isolationCases().filter((c) => c.domain === 'payments-recurring-charge');
    assertIsolation(await runIsolationMatrix(cases));
  });
});

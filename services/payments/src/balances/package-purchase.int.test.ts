import { createHmac, randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import {
  FakePaymentProvider,
  type CreatePaymentInput,
  type CreatePaymentResult,
  type PaymentProvider,
} from '@koovela/platform-payments';
import {
  ACTOR_HEADER,
  currentTenant,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
} from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { assertIsolation, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { handlePaymentApproved } from '../checkout/on-approved.ts';
import { approveFeeConfigVersion, proposeFeeConfigVersion } from '../fees/repository.ts';
import { paymentsPlugin } from '../index.ts';
import { registerPackagePurchaseIsolationCase } from '../isolation.cases.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { adjustBalance, listConsumerBalances } from './ledger.ts';
import { consume, release, reserve } from './operations.ts';

/**
 * T055 / T056 / T078 (012 US8):
 * - Compra de pacote com cartão síncrono: `kind = 'package'`, split + taxas persistidas, versão congelada
 *   em `payments_package_purchase`, crédito automático em `payments_balance_account` e evento
 *   `payments.balance.changed.v1` em `payments_outbox` (`exchange: 'payments.events'`, zero PII);
 * - Compra de pacote com Pix assíncrono + webhook duplicado (2×) → exatamente 1 conta creditada e 1 `credit`;
 * - `scope = all_branches` (`scope_branch_id = null`): após encerramento da filial A, saldo continua
 *   reservável e consumível na filial B do mesmo negócio;
 * - `scope = purchase_branch` (`scope_branch_id = filial A`): reserva na filial B responde
 *   `409 payments.balance_wrong_branch`;
 * - `adjustBalance`: ajuste positivo e negativo; tentativa abaixo de `reserved` responde `409`;
 * - `listConsumerBalances`: retorna `available`, `reserved`, `used` e `package_name` exatos;
 * - Isolamento multi-tenant (`POST /v1/consumer/packages/{id}/payments` tenant A → B = 404) e consumidor.
 */
const GW = 'pkg-purchase-gw-secret-0123456789';
const WEBHOOK_SECRET = 'pkg-purchase-webhook-secret';
const { a: ISO_TENANT_A, b: ISO_TENANT_B } = isolationTenants();
const TENANT_A = ISO_TENANT_A.tenant_id;
const TENANT_B = ISO_TENANT_B.tenant_id;
const BUSINESS_A = '01950000-0000-7000-8000-0000000000a2';
const BUSINESS_B = '01950000-0000-7000-8000-0000000000b2';
const BRANCH_A = '01950000-0000-7000-8000-00000000001a';
const BRANCH_B = '01950000-0000-7000-8000-00000000001b';
const CONSUMER_1 = '01950000-0000-7000-8000-0000000000c1';
const CONSUMER_2 = '01950000-0000-7000-8000-0000000000c2';
const ADMIN_1 = '01950000-0000-7000-8000-0000000000d1';
const ADMIN_2 = '01950000-0000-7000-8000-0000000000d2';

class SpyPaymentProvider extends FakePaymentProvider implements PaymentProvider {
  public readonly createPaymentCalls: CreatePaymentInput[] = [];

  override async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    this.createPaymentCalls.push(input);
    return super.createPayment(input);
  }
}

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tenantDbs = new Map<string, Kysely<any>>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let dbA: Kysely<any>;
let app: FastifyInstance;
let provider: SpyPaymentProvider;
let feeConfigVersionId = '';
let businessAPspRef = '';

const catalogStore = new Map<string, CatalogPackageInfo>();
const catalog: CatalogPackagePort = {
  getPackageForPurchase: async (tenantId, packageId) => catalogStore.get(`${tenantId}:${packageId}`) ?? null,
};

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

function consumerHeaders(tenantId: string, consumerId: string, key: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW,
    'x-tenant-id': tenantId,
    [ACTOR_HEADER]: encodeActor({
      kind: 'consumer',
      subject_id: consumerId,
      tenant_id: tenantId,
      auth_time: Math.floor(Date.now() / 1000),
      session_id: randomUUID(),
    }),
    [ROLES_HEADER]: 'consumer',
    'idempotency-key': key,
  };
}

function signWebhook(body: string): string {
  return createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex');
}

function seedCatalogPackage(
  tenantId: string,
  businessId: string,
  overrides: Partial<CatalogPackageInfo> = {},
): CatalogPackageInfo {
  const pkg: CatalogPackageInfo = {
    package_id: randomUUID(),
    package_version_id: randomUUID(),
    business_id: businessId,
    name: 'Pacote 5 Escovas',
    sessions: 5,
    price_cents: 25_000n,
    scope_branch_id: null,
    scope: 'all_branches',
    validity_days: 90,
    active: true,
    ...overrides,
  };
  catalogStore.set(`${tenantId}:${pkg.package_id}`, pkg);
  return pkg;
}

async function seedActivePayee(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  tenantId: string,
  businessId: string,
): Promise<{ payeeId: string; pspRecipientRef: string }> {
  const payee = await registerPayee(db, provider, {
    tenantId,
    level: 'business',
    ownerRef: businessId,
    holderKind: 'pj',
    holderName: 'Salao Pacote LTDA',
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
  return { payeeId: payee.payee_id, pspRecipientRef: payee.psp_recipient_ref };
}

async function outboxEventsForAccount(accountId: string, eventType?: string) {
  const rows = await dbA
    .selectFrom('payments_outbox')
    .select(['event_id', 'event_type', 'exchange', 'payload'])
    .execute();
  return rows
    .map((r) => ({
      event_id: String(r.event_id),
      event_type: String(r.event_type),
      exchange: String(r.exchange),
      payload: (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as {
        event_id: string;
        event_type: string;
        version: number;
        tenant_id: string;
        occurred_at: string;
        actor: { id: string; type: string };
        correlation_id: string;
        data: Record<string, unknown>;
      },
    }))
    .filter(
      (e) =>
        e.payload.data?.account_id === accountId &&
        (eventType === undefined || e.event_type === eventType),
    );
}

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  });
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_pkg_platform').execute(root);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_pkg_tenant_a').execute(root);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_pkg_tenant_b').execute(root);
  await root.destroy();

  platformDb = openMigrationDb(
    { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' },
    'test_pkg_platform',
    5,
  ) as never;
  for (const up of [upPlatform0002, upPlatform0003, upPlatform0007, upPlatform0013]) {
    await up(platformDb as never);
  }

  dbA = openMigrationDb(
    { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' },
    'test_pkg_tenant_a',
    10,
  ) as never;
  for (const up of tenantMigrations) await up(dbA as never);
  tenantDbs.set(TENANT_A, dbA);

  const dbB = openMigrationDb(
    { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' },
    'test_pkg_tenant_b',
    5,
  ) as never;
  for (const up of tenantMigrations) await up(dbB as never);
  tenantDbs.set(TENANT_B, dbB);

  provider = new SpyPaymentProvider();

  const payeeA = await seedActivePayee(dbA, TENANT_A, BUSINESS_A);
  businessAPspRef = payeeA.pspRecipientRef;
  await seedActivePayee(dbB, TENANT_B, BUSINESS_B);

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
    webhookSecret: () => WEBHOOK_SECRET,
  });
  await app.ready();

  // Fail-closed check before approving any fee config version.
  const missingFeePkg = seedCatalogPackage(TENANT_A, BUSINESS_A);
  const noFeeRes = await app.inject({
    method: 'POST',
    url: `/v1/consumer/packages/${missingFeePkg.package_id}/payments`,
    headers: consumerHeaders(TENANT_A, CONSUMER_1, `idem_nofee_${randomUUID()}`),
    payload: { method: 'card', card_token: 'tok_card_ok' },
  });
  expect(noFeeRes.statusCode).toBe(503);
  expect(noFeeRes.json()).toMatchObject({ code: 'payments.fee_config_missing' });

  const proposed = await proposeFeeConfigVersion(platformDb, {
    takeRateBps: 500, // 5%
    bookingFeeCents: 150n, // R$ 1,50
    idleFeeBps: 0,
    validFrom: new Date('2026-01-01T00:00:00.000Z'),
    actorId: ADMIN_1,
  });
  const approved = await approveFeeConfigVersion(platformDb, {
    versionId: proposed.id,
    approverId: ADMIN_2,
  });
  feeConfigVersionId = approved.id;
}, 180_000);

afterAll(async () => {
  await app?.close();
  for (const db of tenantDbs.values()) await db.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

describe('compra de pacotes e livro de saldos (T055/T056/T078)', () => {
  it('cartão síncrono: kind=package, split+taxas persistidas, versão congelada, crédito automático e evento payments.balance.changed.v1', async () => {
    const pkg = seedCatalogPackage(TENANT_A, BUSINESS_A, {
      name: 'Pacote 5 Escovas VIP',
      sessions: 5,
      price_cents: 20_000n,
      scope: 'all_branches',
      validity_days: 60,
    });
    const callsBefore = provider.createPaymentCalls.length;
    const idemKey = `idem_card_pkg_${randomUUID()}`;

    const res = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${pkg.package_id}/payments`,
      headers: consumerHeaders(TENANT_A, CONSUMER_1, idemKey),
      payload: { method: 'card', card_token: 'tok_card_ok' },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json() as { payment_id: string; state: string; credited_account_id: string };
    expect(body.state).toBe('approved');
    expect(body.credited_account_id).toBeTruthy();

    // PSP received Koovela + business split summing to gross amount.
    const pspCall = provider.createPaymentCalls[callsBefore]!;
    expect(pspCall.splits.length).toBe(2);
    expect(pspCall.splits.reduce((s, r) => s + r.amountCents.cents, 0n)).toBe(20_000n);
    expect(pspCall.splits.some((r) => r.pspRecipientRef === businessAPspRef)).toBe(true);

    // Persisted payment has kind = 'package'.
    const paymentRow = await dbA
      .selectFrom('payments_payment')
      .select(['id', 'kind', 'state', 'amount_cents'])
      .where('id', '=', body.payment_id)
      .executeTakeFirstOrThrow();
    expect(paymentRow.kind).toBe('package');
    expect(paymentRow.state).toBe('approved');
    expect(BigInt(paymentRow.amount_cents)).toBe(20_000n);

    // Split persisted with the dual-approved fee config version.
    const splitRow = await dbA
      .selectFrom('payments_split')
      .select(['id', 'fee_config_version_id'])
      .where('payment_id', '=', body.payment_id)
      .executeTakeFirstOrThrow();
    expect(splitRow.fee_config_version_id).toBe(feeConfigVersionId);

    // Frozen purchase record.
    const purchase = await dbA
      .selectFrom('payments_package_purchase')
      .selectAll()
      .where('payment_id', '=', body.payment_id)
      .executeTakeFirstOrThrow();
    expect(purchase.package_id).toBe(pkg.package_id);
    expect(purchase.package_version_id).toBe(pkg.package_version_id);
    expect(purchase.package_name).toBe('Pacote 5 Escovas VIP');
    expect(Number(purchase.sessions)).toBe(5);
    expect(purchase.scope_branch_id).toBeNull();
    expect(purchase.credited_account_id).toBe(body.credited_account_id);

    // Outbox event published with zero PII and standard envelope.
    const events = await outboxEventsForAccount(body.credited_account_id, 'payments.balance.changed.v1');
    expect(events).toHaveLength(1);
    expect(events[0]!.exchange).toBe('payments.events');
    expect(events[0]!.payload).toMatchObject({
      event_type: 'payments.balance.changed.v1',
      version: 1,
      tenant_id: TENANT_A,
      data: {
        account_id: body.credited_account_id,
        consumer_id: CONSUMER_1,
        business_id: BUSINESS_A,
        entry_type: 'credit',
        quantity: 5,
        balance: 5,
        reserved: 0,
        available: 5,
      },
    });
    expect(events[0]!.payload.event_id).toBeTruthy();
    expect(events[0]!.payload.occurred_at).toBeTruthy();
    expect(events[0]!.payload.actor.id).toBeTruthy();
    expect(events[0]!.payload.correlation_id).toBeTruthy();
    expect(JSON.stringify(events[0]!.payload)).not.toMatch(/cpf|cnpj|email|phone|pan|cvv/i);

    // Replay with the same Idempotency-Key does not create a second account or event.
    const replay = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${pkg.package_id}/payments`,
      headers: consumerHeaders(TENANT_A, CONSUMER_1, idemKey),
      payload: { method: 'card', card_token: 'tok_card_ok' },
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.json().credited_account_id).toBe(body.credited_account_id);
    expect(await outboxEventsForAccount(body.credited_account_id, 'payments.balance.changed.v1')).toHaveLength(1);
  });

  it('Pix assíncrono + webhook duplicado (2×): credita exatamente 1 conta, 1 lançamento credit e 1 evento', async () => {
    const pkg = seedCatalogPackage(TENANT_A, BUSINESS_A, {
      name: 'Pacote 3 Manicures Pix',
      sessions: 3,
      price_cents: 12_000n,
      validity_days: 30,
    });
    const res = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${pkg.package_id}/payments`,
      headers: consumerHeaders(TENANT_A, CONSUMER_1, `idem_pix_pkg_${randomUUID()}`),
      payload: { method: 'pix' },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { payment_id: string; state: string; pix?: { copy_paste: string } };
    expect(body.state).toBe('pending');
    expect(body.pix?.copy_paste).toBeTruthy();

    // Not credited yet.
    expect(
      await dbA
        .selectFrom('payments_balance_account')
        .select('account_id')
        .where('purchase_payment_id', '=', body.payment_id)
        .execute(),
    ).toHaveLength(0);

    const pmt = await dbA
      .selectFrom('payments_payment')
      .select('psp_payment_ref')
      .where('id', '=', body.payment_id)
      .executeTakeFirstOrThrow();

    const pspEventId = `evt_pix_pkg_${randomUUID()}`;
    const rawWebhook = JSON.stringify({
      pspEventId,
      type: 'payment.approved',
      occurredAt: new Date().toISOString(),
      payload: {
        tenantId: TENANT_A,
        paymentId: body.payment_id,
        pspPaymentRef: pmt.psp_payment_ref,
        pspFeeCents: 120,
      },
    });

    // Deliver the exact same webhook twice.
    for (let i = 0; i < 2; i += 1) {
      const wh = await app.inject({
        method: 'POST',
        url: '/v1/webhooks/psp/fake',
        headers: { 'content-type': 'application/json', 'x-psp-signature': signWebhook(rawWebhook) },
        payload: rawWebhook,
      });
      expect(wh.statusCode).toBe(200);
    }

    const accounts = await dbA
      .selectFrom('payments_balance_account')
      .select(['account_id', 'balance', 'reserved'])
      .where('purchase_payment_id', '=', body.payment_id)
      .execute();
    expect(accounts).toHaveLength(1);
    const accountId = String(accounts[0]!.account_id);
    expect({ balance: Number(accounts[0]!.balance), reserved: Number(accounts[0]!.reserved) }).toEqual({
      balance: 3,
      reserved: 0,
    });

    const creditEntries = await dbA
      .selectFrom('payments_balance_entry')
      .select(['type', 'quantity'])
      .where('account_id', '=', accountId)
      .where('type', '=', 'credit')
      .execute();
    expect(creditEntries).toHaveLength(1);
    expect(Number(creditEntries[0]!.quantity)).toBe(3);

    const purchase = await dbA
      .selectFrom('payments_package_purchase')
      .select('credited_account_id')
      .where('payment_id', '=', body.payment_id)
      .executeTakeFirstOrThrow();
    expect(purchase.credited_account_id).toBe(accountId);

    expect(await outboxEventsForAccount(accountId, 'payments.balance.changed.v1')).toHaveLength(1);
  });

  it('scope all_branches continua reservável e consumível na filial B após encerramento da filial A; single_branch recusa filial B', async () => {
    const allPkg = seedCatalogPackage(TENANT_A, BUSINESS_A, {
      name: 'Pacote Multi-Filial',
      sessions: 2,
      price_cents: 10_000n,
      scope: 'all_branches',
      scope_branch_id: null,
    });
    const allRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${allPkg.package_id}/payments`,
      headers: consumerHeaders(TENANT_A, CONSUMER_1, `idem_all_${randomUUID()}`),
      payload: { method: 'card', branch_id: BRANCH_A, card_token: 'tok_card_ok' },
    });
    expect(allRes.statusCode).toBe(201);
    const allAccountId = allRes.json().credited_account_id as string;

    // Simulate branch A closed — consumer uses balance on branch B of the same business.
    const apptB = randomUUID();
    const resB = await reserve(dbA, {
      tenantId: TENANT_A,
      accountId: allAccountId,
      appointmentId: apptB,
      branchId: BRANCH_B,
      consumerId: CONSUMER_1,
    });
    expect(resB).toMatchObject({ balance: 2, reserved: 1, available: 1 });
    const consB = await consume(dbA, {
      tenantId: TENANT_A,
      accountId: allAccountId,
      appointmentId: apptB,
      consumerId: CONSUMER_1,
    });
    expect(consB).toMatchObject({ balance: 1, reserved: 0, available: 1 });

    // Single-branch package bought at branch A rejects branch B with 409 payments.balance_wrong_branch.
    const singlePkg = seedCatalogPackage(TENANT_A, BUSINESS_A, {
      name: 'Pacote Filial A',
      sessions: 2,
      price_cents: 10_000n,
      scope: 'purchase_branch',
      scope_branch_id: null,
    });
    const singleRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${singlePkg.package_id}/payments`,
      headers: consumerHeaders(TENANT_A, CONSUMER_1, `idem_single_${randomUUID()}`),
      payload: { method: 'card', branch_id: BRANCH_A, card_token: 'tok_card_ok' },
    });
    expect(singleRes.statusCode).toBe(201);
    const singleAccountId = singleRes.json().credited_account_id as string;

    await expect(
      reserve(dbA, {
        tenantId: TENANT_A,
        accountId: singleAccountId,
        appointmentId: randomUUID(),
        branchId: BRANCH_B,
        consumerId: CONSUMER_1,
      }),
    ).rejects.toMatchObject({ code: 'payments.balance_wrong_branch', status: 409 });

    const okA = await reserve(dbA, {
      tenantId: TENANT_A,
      accountId: singleAccountId,
      appointmentId: randomUUID(),
      branchId: BRANCH_A,
      consumerId: CONSUMER_1,
    });
    expect(okA).toMatchObject({ balance: 2, reserved: 1, available: 1 });
  });

  it('adjustBalance e listConsumerBalances: ajuste +/-, bloqueio abaixo de reserved e cálculo exato de available/reserved/used/package_name', async () => {
    const owner = randomUUID();
    const pkg = seedCatalogPackage(TENANT_A, BUSINESS_A, {
      name: 'Pacote 5 Sessões Corte',
      sessions: 5,
      price_cents: 25_000n,
    });
    const buy = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${pkg.package_id}/payments`,
      headers: consumerHeaders(TENANT_A, owner, `idem_ledger_${randomUUID()}`),
      payload: { method: 'card', card_token: 'tok_card_ok' },
    });
    expect(buy.statusCode).toBe(201);
    const accountId = buy.json().credited_account_id as string;

    const a1 = randomUUID();
    const a2 = randomUUID();
    const a3 = randomUUID();
    await reserve(dbA, { tenantId: TENANT_A, accountId, appointmentId: a1, consumerId: owner });
    await consume(dbA, { tenantId: TENANT_A, accountId, appointmentId: a1, consumerId: owner });
    await reserve(dbA, { tenantId: TENANT_A, accountId, appointmentId: a2, consumerId: owner });
    await release(dbA, { tenantId: TENANT_A, accountId, appointmentId: a2, consumerId: owner });
    await reserve(dbA, { tenantId: TENANT_A, accountId, appointmentId: a3, consumerId: owner });

    // Before adjust: 5 credited - 1 consumed = 4 balance, 1 reserved, 3 available, 1 used.
    const before = await listConsumerBalances(dbA, owner);
    expect(before).toEqual([
      expect.objectContaining({
        account_id: accountId,
        balance: 4,
        reserved: 1,
        available: 3,
        used: 1,
        package_name: 'Pacote 5 Sessões Corte',
      }),
    ]);

    // Positive adjust (+2).
    const up = await adjustBalance(dbA, {
      tenantId: TENANT_A,
      accountId,
      delta: 2,
      reason: 'bonificacao_atendimento',
      actorId: ADMIN_1,
    });
    expect(up).toMatchObject({ balance: 6, reserved: 1, available: 5 });

    // Negative adjust (-1).
    const down = await adjustBalance(dbA, {
      tenantId: TENANT_A,
      accountId,
      delta: -1,
      reason: 'correcao_manual',
      actorId: ADMIN_1,
    });
    expect(down).toMatchObject({ balance: 5, reserved: 1, available: 4 });

    // Adjust that would leave balance < reserved (5 + (-5) = 0 < 1) fails with 409.
    await expect(
      adjustBalance(dbA, {
        tenantId: TENANT_A,
        accountId,
        delta: -5,
        reason: 'indevido',
        actorId: ADMIN_1,
      }),
    ).rejects.toMatchObject({ code: 'payments.insufficient_balance', status: 409 });

    // Validation rejects zero delta and blank reason.
    await expect(
      adjustBalance(dbA, { tenantId: TENANT_A, accountId, delta: 0, reason: 'x', actorId: ADMIN_1 }),
    ).rejects.toMatchObject({ code: 'payments.balance_invalid', status: 422 });
    await expect(
      adjustBalance(dbA, { tenantId: TENANT_A, accountId, delta: 1, reason: '   ', actorId: ADMIN_1 }),
    ).rejects.toMatchObject({ code: 'payments.balance_invalid', status: 422 });

    const adjustEntries = await dbA
      .selectFrom('payments_balance_entry')
      .select(['type', 'quantity', 'reason'])
      .where('account_id', '=', accountId)
      .where('type', '=', 'adjust')
      .orderBy('occurred_at', 'asc')
      .execute();
    expect(adjustEntries).toHaveLength(2);
    expect(Number(adjustEntries[0]!.quantity)).toBe(2);
    expect(String(adjustEntries[0]!.reason)).toContain('+2:');
    expect(Number(adjustEntries[1]!.quantity)).toBe(1);
    expect(String(adjustEntries[1]!.reason)).toContain('-1:');

    const adjustEvents = (await outboxEventsForAccount(accountId, 'payments.balance.changed.v1')).filter(
      (e) => e.payload.data.entry_type === 'adjust',
    );
    expect(adjustEvents).toHaveLength(2);
    expect(adjustEvents.map((e) => e.payload.data.quantity)).toEqual([2, -1]);

    // Another consumer never sees this balance.
    expect(await listConsumerBalances(dbA, CONSUMER_2)).toEqual([]);
  });

  it('pacote inativo, sem nome ou inexistente é recusado; isolamento multi-tenant A → B responde 404', async () => {
    const inactivePkg = seedCatalogPackage(TENANT_A, BUSINESS_A, { active: false });
    const inactiveRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${inactivePkg.package_id}/payments`,
      headers: consumerHeaders(TENANT_A, CONSUMER_1, `idem_inact_${randomUUID()}`),
      payload: { method: 'pix' },
    });
    expect(inactiveRes.statusCode).toBe(404);

    const blankNamePkg = seedCatalogPackage(TENANT_A, BUSINESS_A, { name: '   ' });
    const blankNameRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${blankNamePkg.package_id}/payments`,
      headers: consumerHeaders(TENANT_A, CONSUMER_1, `idem_blank_${randomUUID()}`),
      payload: { method: 'pix' },
    });
    expect(blankNameRes.statusCode).toBe(503);
    expect(blankNameRes.json()).toMatchObject({ code: 'platform.dependency_unavailable' });

    const missingRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${randomUUID()}/payments`,
      headers: consumerHeaders(TENANT_A, CONSUMER_1, `idem_miss_${randomUUID()}`),
      payload: { method: 'pix' },
    });
    expect(missingRes.statusCode).toBe(404);

    const badBodyRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${inactivePkg.package_id}/payments`,
      headers: consumerHeaders(TENANT_A, CONSUMER_1, `idem_bad_${randomUUID()}`),
      payload: { method: 'card' },
    });
    expect(badBodyRes.statusCode).toBe(422);
    expect(badBodyRes.json()).toMatchObject({ code: 'platform.validation_failed' });

    registerPackagePurchaseIsolationCase({
      app,
      gatewayToken: GW,
      async seedPackage() {
        const tid = currentTenant() as string;
        const biz = tid === TENANT_B ? BUSINESS_B : BUSINESS_A;
        const pkg = seedCatalogPackage(tid, biz);
        return { packageId: pkg.package_id, consumerId: CONSUMER_1 };
      },
    });
    const cases = isolationCases().filter((c) => c.domain === 'payments-package-purchase');
    assertIsolation(await runIsolationMatrix(cases));
  });

  it('atomicidade na aprovação e recuperação em retry: erro no crédito reverte approved → pending; approved com credited_account_id=NULL é recuperado exatamente 1 vez', async () => {
    const owner = randomUUID();
    const pkg = seedCatalogPackage(TENANT_A, BUSINESS_A, {
      name: 'Pacote Atomicidade Pix',
      sessions: 4,
      price_cents: 16_000n,
      validity_days: 45,
    });
    const res = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${pkg.package_id}/payments`,
      headers: consumerHeaders(TENANT_A, owner, `idem_atomic_${randomUUID()}`),
      payload: { method: 'pix' },
    });
    expect(res.statusCode).toBe(201);
    const paymentId = res.json().payment_id as string;

    // 1) Injected failure during credit rolls back payments_payment.state, outbox, and balance rows.
    let expiredChecked = 0;
    await expect(
      handlePaymentApproved(
        {
          tenantDb: dbA,
          provider,
          isAppointmentExpired: async () => {
            expiredChecked += 1;
            return true;
          },
          creditPackageForPayment: async () => {
            throw new Error('simulated credit failure');
          },
        },
        {
          tenantId: TENANT_A,
          paymentId,
          pspFeeCents: 100n,
          occurredAt: new Date(),
          correlationId: randomUUID(),
        },
      ),
    ).rejects.toThrow('simulated credit failure');

    // Package payments must never query appointment expiration.
    expect(expiredChecked).toBe(0);

    const afterRollback = await dbA
      .selectFrom('payments_payment')
      .select('state')
      .where('id', '=', paymentId)
      .executeTakeFirstOrThrow();
    expect(afterRollback.state).toBe('pending');
    expect(
      await dbA
        .selectFrom('payments_balance_account')
        .select('account_id')
        .where('purchase_payment_id', '=', paymentId)
        .execute(),
    ).toHaveLength(0);
    expect(
      await dbA
        .selectFrom('payments_journal')
        .select('id')
        .where('reference_id', '=', paymentId)
        .execute(),
    ).toHaveLength(0);

    // 2) Simulate already-approved package payment whose credit record was left NULL (crash recovery).
    await dbA
      .updateTable('payments_payment')
      .set({ state: 'approved', last_psp_event_at: new Date() })
      .where('id', '=', paymentId)
      .execute();

    const retry1 = await handlePaymentApproved(
      { tenantDb: dbA, provider },
      {
        tenantId: TENANT_A,
        paymentId,
        pspFeeCents: 100n,
        occurredAt: new Date(),
        correlationId: randomUUID(),
      },
    );
    expect(retry1.outcome).toBe('ignored_out_of_order');

    const purchaseAfter = await dbA
      .selectFrom('payments_package_purchase')
      .select('credited_account_id')
      .where('payment_id', '=', paymentId)
      .executeTakeFirstOrThrow();
    expect(purchaseAfter.credited_account_id).toBeTruthy();
    const recoveredAccountId = String(purchaseAfter.credited_account_id);

    const accounts = await dbA
      .selectFrom('payments_balance_account')
      .select(['account_id', 'balance'])
      .where('purchase_payment_id', '=', paymentId)
      .execute();
    expect(accounts).toHaveLength(1);
    expect(accounts[0]!.account_id).toBe(recoveredAccountId);
    expect(Number(accounts[0]!.balance)).toBe(4);
    expect(await outboxEventsForAccount(recoveredAccountId, 'payments.balance.changed.v1')).toHaveLength(1);

    // 3) Second retry after credited_account_id is populated does not duplicate account, entry, or event.
    const retry2 = await handlePaymentApproved(
      { tenantDb: dbA, provider },
      {
        tenantId: TENANT_A,
        paymentId,
        pspFeeCents: 100n,
        occurredAt: new Date(),
        correlationId: randomUUID(),
      },
    );
    expect(retry2.outcome).toBe('ignored_out_of_order');
    expect(
      await dbA
        .selectFrom('payments_balance_account')
        .select('account_id')
        .where('purchase_payment_id', '=', paymentId)
        .execute(),
    ).toHaveLength(1);
    expect(
      await dbA
        .selectFrom('payments_balance_entry')
        .select('entry_id')
        .where('account_id', '=', recoveredAccountId)
        .where('type', '=', 'credit')
        .execute(),
    ).toHaveLength(1);
    expect(await outboxEventsForAccount(recoveredAccountId, 'payments.balance.changed.v1')).toHaveLength(1);
  });
});

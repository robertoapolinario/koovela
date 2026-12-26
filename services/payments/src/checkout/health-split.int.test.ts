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
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
} from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { up as upTenant0001 } from '../../migrations/0001_tenant.ts';
import { up as upPlatform0002 } from '../../migrations/0002_saved_card.ts';
import { up as upPlatform0003 } from '../../migrations/0003_platform.ts';
import { up as upTenant0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as upTenant0005 } from '../../migrations/0005_relax_split_part_checks.ts';
import { up as upTenant0006 } from '../../migrations/0006_checkout_tenant.ts';
import { up as upPlatform0007 } from '../../migrations/0007_saved_cards_and_attempts.ts';
import { up as upTenant0008 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as upPlatform0013 } from '../../migrations/0013_saved_card_consumer_ref.ts';
import { up as upTenant0009 } from '../../migrations/0009_on_site_and_payment_requests.ts';
import { up as upTenant0010 } from '../../migrations/0010_us6_refunds_chargebacks.ts';
import { up as upTenant0011 } from '../../migrations/0011_drop_unused_balance_tables.ts';
import { up as upTenant0012 } from '../../migrations/0012_balance_ledger.ts';
import { up as upTenant0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { up as upTenant0015 } from '../../migrations/0015_payment_branch.ts';
import { up as upTenant0017 } from '../../migrations/0017_payee_owner_id.ts';
import { up as upTenant0018 } from '../../migrations/0018_payment_split_context.ts';
import { up as upTenant0019 } from '../../migrations/0019_package_purchase.ts';
import type { CatalogPackageInfo } from '../clients/catalog.ts';
import type { AppointmentPaymentContext, SchedulingPort } from '../clients/scheduling.ts';
import { httpTenancyVerticalClient } from '../clients/tenancy.ts';
import { approveFeeConfigVersion, proposeFeeConfigVersion } from '../fees/repository.ts';
import { paymentsPlugin } from '../index.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { createPaymentRequest } from './payment-request.ts';

/**
 * REQ-PAG-046 (012): em saúde a Koovela fica só com a taxa de agendamento, sem percentual, nas três cobranças
 * online (agendamento, pedido de pagamento e pacote). A vertical vem da rota interna da 005, pelo cliente HTTP
 * padrão do plugin; sem resposta dela, a cobrança para antes do PSP.
 */
const GW = 'health-split-gw';
const WEBHOOK_SECRET = 'health-split-webhook-secret';
const TENANT = '01900000-0000-7000-8000-0000000000f1';
const HEALTH = '01900000-0000-7000-8000-0000000000b8';
const BEAUTY = '01900000-0000-7000-8000-0000000000b9';
const TENANCY_TOKEN = 'tenancy-token-de-teste-com-32-caracteres';
const BRANCH = '01900000-0000-7000-8000-0000000000b1';
const CONSUMER = '01900000-0000-7000-8000-0000000000c1';
const ADMIN_1 = '0194f3a1-0000-7000-8000-0000000000d1';
const ADMIN_2 = '0194f3a1-0000-7000-8000-0000000000d2';

class SpyPaymentProvider extends FakePaymentProvider implements PaymentProvider {
  public readonly createPaymentCalls: CreatePaymentInput[] = [];

  override async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    this.createPaymentCalls.push(input);
    return super.createPayment(input);
  }
}

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tenantDb: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;
let app: FastifyInstance;
let provider: SpyPaymentProvider;
const recipients = new Map<string, string>();

/** 005 simulada por HTTP: exercita o cliente e a credencial que o plugin usa por padrão. */
let tenancyApp: FastifyInstance;
let tenancyDown = false;

const packages = new Map<string, CatalogPackageInfo>();

const contexts = new Map<string, AppointmentPaymentContext>();
const scheduling: SchedulingPort = {
  getPaymentContext: async (_t, id) => contexts.get(id) ?? null,
};

function consumerHeaders(key: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW,
    'x-tenant-id': TENANT,
    [ACTOR_HEADER]: encodeActor({
      kind: 'consumer',
      subject_id: CONSUMER,
      tenant_id: TENANT,
      auth_time: Math.floor(Date.now() / 1000),
      session_id: randomUUID(),
    }),
    [ROLES_HEADER]: 'consumer',
    'idempotency-key': key,
  };
}

function seedAppointment(businessId: string, amountCents: bigint): string {
  const id = randomUUID();
  contexts.set(id, {
    appointment_id: id,
    business_id: businessId,
    branch_id: BRANCH,
    consumer_id: CONSUMER,
    state: 'PENDENTE_PAGAMENTO',
    amount_cents: amountCents,
    amount_due_cents: amountCents,
    charge_kind: 'full',
    currency: 'BRL',
    hold_expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
  });
  return id;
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
  await sql`CREATE DATABASE IF NOT EXISTS health_split_tenant`.execute(root);
  await sql`CREATE DATABASE IF NOT EXISTS health_split_platform`.execute(root);
  await root.destroy();

  tenantDb = openMigrationDb({ ...conn, database: 'health_split_tenant' } as never) as never;
  await sql`USE health_split_tenant`.execute(tenantDb);
  for (const up of [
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
    upTenant0017,
    upTenant0018,
    upTenant0019,
  ]) {
    await up(tenantDb);
  }

  platformDb = openMigrationDb({ ...conn, database: 'health_split_platform' } as never) as never;
  await sql`USE health_split_platform`.execute(platformDb);
  for (const up of [upPlatform0002, upPlatform0003, upPlatform0007, upPlatform0013]) {
    await up(platformDb);
  }

  provider = new SpyPaymentProvider();

  for (const businessId of [HEALTH, BEAUTY]) {
    const payee = await registerPayee(tenantDb, provider, {
      tenantId: TENANT,
      level: 'business',
      ownerRef: businessId,
      holderKind: 'pj',
      holderName: 'Clinica Split LTDA',
      holderDocument: '12345678000199',
      bankAccount: { bank_code: '001', branch: '0001', account: '54321', type: 'checking' },
      actor: {
        id: randomUUID(),
        profile: 'owner',
        ip: '127.0.0.1',
        requestId: randomUUID(),
        correlationId: randomUUID(),
      },
    });
    await applyPayeeWebhookState(tenantDb, {
      tenantId: TENANT,
      pspRecipientRef: payee.psp_recipient_ref,
      state: 'active',
      correlationId: randomUUID(),
    });
    recipients.set(businessId, payee.psp_recipient_ref);
  }

  const proposed = await proposeFeeConfigVersion(platformDb, {
    takeRateBps: 500,
    bookingFeeCents: 100n,
    idleFeeBps: 200,
    validFrom: new Date('2026-01-01T00:00:00.000Z'),
    actorId: ADMIN_1,
  });
  await approveFeeConfigVersion(platformDb, { versionId: proposed.id, approverId: ADMIN_2 });

  tenancyApp = Fastify();
  tenancyApp.get('/v1/internal/tenancy/businesses/summary', async (req, reply) => {
    if (tenancyDown) return reply.status(500).send({});
    if (req.headers.authorization !== `Bearer ${TENANCY_TOKEN}` || req.headers['x-tenant-id'] !== TENANT) {
      return reply.status(401).send({});
    }
    return {
      items: [
        { business_id: BEAUTY, health_restrictions: false },
        { business_id: HEALTH, health_restrictions: true },
      ],
    };
  });
  vi.stubEnv('CORE_URL', await tenancyApp.listen({ port: 0, host: '127.0.0.1' }));
  vi.stubEnv('TENANCY_SERVICE_TOKEN', TENANCY_TOKEN);

  app = Fastify();
  await app.register(paymentsPlugin, {
    tenantDb: () => tenantDb,
    platformDb,
    provider,
    gatewayToken: () => GW,
    webhookSecret: () => WEBHOOK_SECRET,
    scheduling,
    catalog: { getPackageForPurchase: async (_t, id) => packages.get(id) ?? null },
  });
  await app.ready();
}, 180_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await app?.close();
  await tenancyApp?.close();
  await tenantDb?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

function pspSplit(businessId: string) {
  const { splits } = provider.createPaymentCalls.at(-1)!;
  const of = (ref: string | undefined) => splits.find((s) => s.pspRecipientRef === ref)?.amountCents.cents;
  return { koovela: of('koovela_platform'), business: of(recipients.get(businessId)) };
}

async function savedContext(paymentId: string): Promise<Record<string, unknown>> {
  const row = await tenantDb
    .selectFrom('payments_payment_split_context')
    .select('context_json')
    .where('payment_id', '=', paymentId)
    .executeTakeFirstOrThrow();
  return typeof row.context_json === 'string' ? JSON.parse(row.context_json) : row.context_json;
}

async function persistedParts(paymentId: string): Promise<Record<string, bigint>> {
  const rows = await tenantDb
    .selectFrom('payments_split_part as p')
    .innerJoin('payments_split as s', 's.id', 'p.split_id')
    .select(['p.party', 'p.amount_cents'])
    .where('s.payment_id', '=', paymentId)
    .execute();
  return Object.fromEntries(rows.map((r) => [String(r.party), BigInt(r.amount_cents)]));
}

async function pay(url: string, payload: Record<string, unknown>) {
  return app.inject({ method: 'POST', url, headers: consumerHeaders(`k-${randomUUID()}`), payload });
}

describe('split de saúde no checkout (REQ-PAG-046)', () => {
  it('Pix em saúde: PSP, contexto gravado e split da aprovação assíncrona ficam sem percentual da Koovela', async () => {
    const appointmentId = seedAppointment(HEALTH, 10_000n);
    const res = await pay(`/v1/consumer/appointments/${appointmentId}/payments`, { method: 'pix' });
    expect(res.statusCode, res.body).toBe(201);
    expect(pspSplit(HEALTH)).toEqual({ koovela: 100n, business: 9_900n });

    const paymentId = res.json().payment_id as string;
    expect(await savedContext(paymentId)).toMatchObject({ isHealthVertical: true });

    const payment = await tenantDb
      .selectFrom('payments_payment')
      .select('psp_payment_ref')
      .where('id', '=', paymentId)
      .executeTakeFirstOrThrow();
    const raw = JSON.stringify({
      id: `evt_${randomUUID()}`,
      type: 'payment.approved',
      occurredAt: new Date().toISOString(),
      payload: { tenantId: TENANT, paymentId, pspPaymentRef: String(payment.psp_payment_ref), pspFeeCents: 150 },
    });
    const webhook = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: {
        'content-type': 'application/json',
        'x-psp-signature': createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex'),
      },
      payload: raw,
    });
    expect(webhook.statusCode, webhook.body).toBe(200);
    expect(await persistedParts(paymentId)).toEqual({ koovela_booking_fee: 100n, business: 9_750n });
  });

  it('fora de saúde o percentual da Koovela continua', async () => {
    const appointmentId = seedAppointment(BEAUTY, 10_000n);
    const res = await pay(`/v1/consumer/appointments/${appointmentId}/payments`, {
      method: 'card',
      card_token: 'tok_card_ok',
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(pspSplit(BEAUTY)).toEqual({ koovela: 600n, business: 9_400n });
    expect(await persistedParts(res.json().payment_id)).toEqual({
      koovela_take: 500n,
      koovela_booking_fee: 100n,
      business: 9_400n,
    });
  });

  it('pedido de pagamento em saúde também fica sem percentual', async () => {
    const appointmentId = seedAppointment(HEALTH, 10_000n);
    const request = await createPaymentRequest(tenantDb, {
      tenantId: TENANT,
      appointmentId,
      consumerId: CONSUMER,
      kind: 'remainder',
      amountCents: 6_000n,
      actor: { id: ADMIN_1, profile: 'owner', ip: '127.0.0.1', requestId: randomUUID(), correlationId: randomUUID() },
    });
    const res = await pay(`/v1/consumer/payment-requests/${request.request_id}/payments`, {
      method: 'card',
      card_token: 'tok_card_ok',
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(pspSplit(HEALTH)).toEqual({ koovela: 100n, business: 5_900n });
  });

  it('pacote de negócio de saúde também fica sem percentual', async () => {
    const packageId = randomUUID();
    packages.set(packageId, {
      package_id: packageId,
      package_version_id: randomUUID(),
      business_id: HEALTH,
      name: 'Pacote 5 sessões',
      sessions: 5,
      price_cents: 20_000n,
      scope_branch_id: null,
      scope: 'all_branches',
      validity_days: 90,
      active: true,
    });
    const res = await pay(`/v1/consumer/packages/${packageId}/payments`, {
      method: 'card',
      card_token: 'tok_card_ok',
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(pspSplit(HEALTH)).toEqual({ koovela: 100n, business: 19_900n });
  });

  it('sem resposta da 005, ou com negócio que ela não conhece, recusa com 503 antes de chamar o PSP', async () => {
    const calls = provider.createPaymentCalls.length;
    const appointmentId = seedAppointment(HEALTH, 10_000n);
    tenancyDown = true;
    try {
      const res = await pay(`/v1/consumer/appointments/${appointmentId}/payments`, { method: 'pix' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({ code: 'platform.dependency_unavailable' });
    } finally {
      tenancyDown = false;
    }
    const client = httpTenancyVerticalClient({
      baseUrl: process.env.CORE_URL!,
      token: () => TENANCY_TOKEN,
    });
    await expect(client.isHealthBusiness(TENANT, randomUUID())).rejects.toMatchObject({ status: 503 });
    expect(provider.createPaymentCalls).toHaveLength(calls);
  });
});

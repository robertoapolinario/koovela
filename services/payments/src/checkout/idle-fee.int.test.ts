import { randomUUID } from 'node:crypto';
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
import { GetChargedIdleFeeResponse } from '@koovela/sdk/zod/payments';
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
import type { AppointmentPaymentContext, SchedulingPort } from '../clients/scheduling.ts';
import { approveFeeConfigVersion, proposeFeeConfigVersion } from '../fees/repository.ts';
import { paymentsPlugin } from '../index.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';

/**
 * REQ-FIL-050/051 e SC-006 (014, T036; `[D61]`): a reserva que veio da oferta de horário ocioso paga a taxa em vigor,
 * sobre o que passa pela Koovela; fila comum e saúde nunca pagam. O que foi retido volta para a 014 na P08.
 */
const GW = 'idle-fee-split-gw';
const WEBHOOK_SECRET = 'idle-fee-split-webhook-secret';
const TENANT = '01900000-0000-7000-8000-0000000000f1';
const HEALTH = '01900000-0000-7000-8000-0000000000b8';
const BEAUTY = '01900000-0000-7000-8000-0000000000b9';
const SERVICE_TOKEN = 's'.repeat(40);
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

const AMOUNT = 10_000n;

function seedAppointment(businessId: string, origin: string, due = AMOUNT): string {
  const id = randomUUID();
  contexts.set(id, {
    appointment_id: id,
    business_id: businessId,
    branch_id: BRANCH,
    consumer_id: CONSUMER,
    state: 'PENDENTE_PAGAMENTO',
    origin,
    amount_cents: AMOUNT,
    amount_due_cents: due,
    charge_kind: due < AMOUNT ? 'deposit' : 'full',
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
  await sql`CREATE DATABASE IF NOT EXISTS idle_fee_split_tenant`.execute(root);
  await sql`CREATE DATABASE IF NOT EXISTS idle_fee_split_platform`.execute(root);
  await root.destroy();

  tenantDb = openMigrationDb({ ...conn, database: 'idle_fee_split_tenant' } as never) as never;
  await sql`USE idle_fee_split_tenant`.execute(tenantDb);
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

  platformDb = openMigrationDb({ ...conn, database: 'idle_fee_split_platform' } as never) as never;
  await sql`USE idle_fee_split_platform`.execute(platformDb);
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
    idleFeeBps: 1000,
    validFrom: new Date('2026-01-01T00:00:00.000Z'),
    actorId: ADMIN_1,
  });
  await approveFeeConfigVersion(platformDb, { versionId: proposed.id, approverId: ADMIN_2 });

  tenancyApp = Fastify();
  tenancyApp.get('/v1/internal/tenancy/businesses/summary', async (req, reply) => {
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
    serviceToken: () => SERVICE_TOKEN,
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

async function persistedParts(paymentId: string): Promise<Record<string, bigint>> {
  const rows = await tenantDb
    .selectFrom('payments_split_part as p')
    .innerJoin('payments_split as s', 's.id', 'p.split_id')
    .select(['p.party', 'p.amount_cents'])
    .where('s.payment_id', '=', paymentId)
    .execute();
  return Object.fromEntries(rows.map((r) => [String(r.party), BigInt(r.amount_cents)]));
}

/** Cartão aprovado na hora; devolve o pagamento e as partes gravadas. */
async function pay(appointmentId: string) {
  const res = await app.inject({
    method: 'POST',
    url: `/v1/consumer/appointments/${appointmentId}/payments`,
    headers: consumerHeaders(`k-${randomUUID()}`),
    payload: { method: 'card', card_token: 'tok_card_ok' },
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().payment_id as string;
  return { id, parts: await persistedParts(id) };
}

const charged = (ids: unknown, token = SERVICE_TOKEN) =>
  app.inject({
    method: 'POST',
    url: '/v1/internal/payments/idle-fee/charged',
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': TENANT },
    payload: { appointment_ids: ids },
  });

describe('taxa de horário ocioso no split', () => {
  it('cobra a taxa em vigor só da reserva que veio da oferta', async () => {
    const idle = await pay(seedAppointment(BEAUTY, 'idle_offer'));
    expect(pspSplit(BEAUTY)).toEqual({ koovela: 1_600n, business: 8_400n });
    expect(idle.parts).toEqual({ koovela_take: 500n, koovela_booking_fee: 100n, koovela_idle_fee: 1_000n, business: 8_400n });
    for (const origin of ['waitlist', 'direct']) {
      expect((await pay(seedAppointment(BEAUTY, origin))).parts, origin).toEqual({ koovela_take: 500n, koovela_booking_fee: 100n, business: 9_400n });
    }
  });

  it('em saúde não há taxa, mesmo com a origem da oferta', async () => {
    expect((await pay(seedAppointment(HEALTH, 'idle_offer'))).parts).toEqual({ koovela_booking_fee: 100n, business: 9_900n });
  });

  it('com sinal, a taxa é sobre o que foi pago online', async () => {
    expect((await pay(seedAppointment(BEAUTY, 'idle_offer', 3_000n))).parts).toMatchObject({ koovela_idle_fee: 300n });
  });

  it('informa à 014 o que foi retido, sem a parte devolvida em estorno', async () => {
    const [whole, half, waitlist] = [seedAppointment(BEAUTY, 'idle_offer'), seedAppointment(BEAUTY, 'idle_offer'), seedAppointment(BEAUTY, 'waitlist')];
    await pay(whole);
    const refunded = await pay(half);
    await pay(waitlist);
    expect((await charged([whole, half, waitlist, randomUUID()])).json()).toEqual({ charged_cents: 2_000 });

    await tenantDb
      .insertInto('payments_refund')
      .values({ id: 'r'.repeat(26), payment_id: refunded.id, amount_cents: 5_000, origin: 'manual', state: 'settled', idempotency_key: randomUUID() })
      .execute();
    await tenantDb.updateTable('payments_payment').set({ state: 'partially_refunded' }).where('id', '=', refunded.id).execute();
    const after = await charged([whole, half]);
    expect([after.statusCode, GetChargedIdleFeeResponse.parse(after.json())]).toEqual([200, { charged_cents: 1_500 }]);
    expect((await charged([waitlist])).json()).toEqual({ charged_cents: 0 });
  });

  it('a consulta é só para serviço e recusa lista vazia ou grande demais', async () => {
    expect((await charged([randomUUID()], 'errado')).statusCode).toBe(401);
    for (const ids of [[], Array.from({ length: 501 }, () => randomUUID())]) expect((await charged(ids)).statusCode).toBeGreaterThanOrEqual(400);
  });
});

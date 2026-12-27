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
import { up as upTenant0020 } from '../../migrations/0020_converge_expand.ts';
import { approveFeeConfigVersion, proposeFeeConfigVersion } from '../fees/repository.ts';
import { paymentsPlugin } from '../index.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { createPaymentRequest } from './payment-request.ts';

/**
 * REQ-PAG-043 e `[D68]` (T023): a comissão calculada pela 007 entra no split de cada pagamento, proporcional ao
 * valor cobrado. A 005, a 007 e a 009 respondem por HTTP, pelos clientes padrão do plugin.
 */
const GW = 'commission-split-gw';
const WEBHOOK_SECRET = 'commission-split-webhook-secret';
const TENANT = '01900000-0000-7000-8000-0000000000f1';
const HEALTH = '01900000-0000-7000-8000-0000000000b8';
const BEAUTY = '01900000-0000-7000-8000-0000000000b9';
const SERVICE_TOKEN = 'servico-token-de-teste-com-32-caracteres';
const RULE_CUT = '01900000-0000-7000-8000-0000000000e1';
const RULE_BEARD = '01900000-0000-7000-8000-0000000000e2';
const SETTINGS = '01900000-0000-7000-8000-0000000000e3';
const CUT = '01900000-0000-7000-8000-0000000000a1';
const BEARD = '01900000-0000-7000-8000-0000000000a2';
const NO_RULE = '01900000-0000-7000-8000-0000000000a3';
const PRICED_AT = '2026-12-01T12:00:00.000Z';
const VERIFIED = '01900000-0000-7000-8000-0000000000d3';
const UNVERIFIED = '01900000-0000-7000-8000-0000000000d4';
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

/** Core simulado por HTTP: exercita os clientes e as credenciais que o plugin usa por padrão. */
let coreApp: FastifyInstance;
let workforceDown = false;
const contexts = new Map<string, Record<string, unknown>>();
const quotes: Record<string, unknown>[] = [];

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

/** Centavos como chegam no JSON dos contratos. */
type Cents = ReturnType<typeof Number>;

interface SeedItem {
  readonly service_id: string;
  readonly full_price_cents: Cents;
  readonly discount_cents: Cents;
  readonly rule_version_id: string | null;
}

const cut: SeedItem = { service_id: CUT, full_price_cents: 10_000, discount_cents: 0, rule_version_id: RULE_CUT };

function seedAppointment(input: {
  readonly professionalId: string;
  readonly items?: readonly SeedItem[] | null;
  readonly businessId?: string;
  readonly amountCents?: Cents;
  readonly dueCents?: Cents;
}): string {
  const id = randomUUID();
  const amountCents = input.amountCents ?? 10_000;
  const items = input.items === undefined ? [cut] : input.items;
  contexts.set(id, {
    appointment_id: id,
    business_id: input.businessId ?? BEAUTY,
    branch_id: BRANCH,
    consumer_id: CONSUMER,
    professional_id: input.professionalId,
    service_id: items?.[0]?.service_id ?? CUT,
    state: 'PENDENTE_PAGAMENTO',
    amount_cents: amountCents,
    amount_due_cents: input.dueCents ?? amountCents,
    charge_kind: input.dueCents ? 'deposit' : 'full',
    currency: 'BRL',
    hold_expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    full_price_cents: amountCents,
    loyalty_discount_cents: 0,
    campaign_discount_cents: 0,
    frozen: { commission_rule_version_id: RULE_CUT, commission_settings_version_id: SETTINGS },
    commission: items && {
      settings_version_id: SETTINGS,
      priced_at: PRICED_AT,
      items: items.map((item, i) => ({ position: i + 1, ...item })),
    },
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
  await sql`CREATE DATABASE IF NOT EXISTS commission_split_tenant`.execute(root);
  await sql`CREATE DATABASE IF NOT EXISTS commission_split_platform`.execute(root);
  await root.destroy();

  tenantDb = openMigrationDb({ ...conn, database: 'commission_split_tenant' } as never) as never;
  await sql`USE commission_split_tenant`.execute(tenantDb);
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
    upTenant0020,
  ]) {
    await up(tenantDb);
  }

  platformDb = openMigrationDb({ ...conn, database: 'commission_split_platform' } as never) as never;
  await sql`USE commission_split_platform`.execute(platformDb);
  for (const up of [upPlatform0002, upPlatform0003, upPlatform0007, upPlatform0013]) {
    await up(platformDb);
  }

  provider = new SpyPaymentProvider();

  for (const [level, ownerRef] of [
    ['business', HEALTH],
    ['business', BEAUTY],
    ['professional', VERIFIED],
    ['professional', UNVERIFIED],
  ] as const) {
    const payee = await registerPayee(tenantDb, provider, {
      tenantId: TENANT,
      level,
      ownerRef,
      holderKind: 'pj',
      holderName: 'Recebedor de Teste LTDA',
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
    recipients.set(ownerRef, payee.psp_recipient_ref);
    if (ownerRef === UNVERIFIED) continue;
    await applyPayeeWebhookState(tenantDb, {
      tenantId: TENANT,
      pspRecipientRef: payee.psp_recipient_ref,
      state: 'active',
      correlationId: randomUUID(),
    });
  }

  const proposed = await proposeFeeConfigVersion(platformDb, {
    takeRateBps: 500,
    bookingFeeCents: 100n,
    idleFeeBps: 200,
    validFrom: new Date('2026-01-01T00:00:00.000Z'),
    actorId: ADMIN_1,
  });
  await approveFeeConfigVersion(platformDb, { versionId: proposed.id, approverId: ADMIN_2 });

  coreApp = Fastify();
  coreApp.addHook('onRequest', async (req, reply) => {
    if (req.headers.authorization !== `Bearer ${SERVICE_TOKEN}` || req.headers['x-tenant-id'] !== TENANT) {
      return reply.status(401).send({});
    }
    return undefined;
  });
  coreApp.get('/v1/internal/tenancy/businesses/summary', async () => ({
    items: [
      { business_id: BEAUTY, health_restrictions: false },
      { business_id: HEALTH, health_restrictions: true },
    ],
  }));
  coreApp.get<{ Params: { id: string } }>(
    '/v1/internal/scheduling/appointments/:id/payment-context',
    async (req, reply) => contexts.get(req.params.id) ?? reply.status(404).send({}),
  );
  // Regra de teste: 40% do corte e 33,33% da barba, sobre o valor com desconto.
  coreApp.post<{
    Body: { service_id: string; full_price: { amount_cents: Cents }; discount: { amount_cents: Cents } };
  }>('/v1/internal/workforce/commission/quote', async (req, reply) => {
    if (workforceDown) return reply.status(500).send({});
    quotes.push(req.body);
    if (req.body.service_id === NO_RULE) {
      return reply.status(404).send({ code: 'workforce.commission_rule_missing' });
    }
    const isCut = req.body.service_id === CUT;
    const base = req.body.full_price.amount_cents - req.body.discount.amount_cents;
    const commission = Math.floor((base * (isCut ? 4000 : 3333)) / 10_000);
    return {
      base: { amount_cents: base, currency: 'BRL' },
      commission: { amount_cents: commission, currency: 'BRL' },
      owner_share: { amount_cents: base - commission, currency: 'BRL' },
      rule_version_id: isCut ? RULE_CUT : RULE_BEARD,
      settings_version_id: SETTINGS,
    };
  });
  vi.stubEnv('CORE_URL', await coreApp.listen({ port: 0, host: '127.0.0.1' }));
  for (const name of ['TENANCY_SERVICE_TOKEN', 'SCHEDULING_SERVICE_TOKEN', 'WORKFORCE_SERVICE_TOKEN']) {
    vi.stubEnv(name, SERVICE_TOKEN);
  }

  app = Fastify();
  await app.register(paymentsPlugin, {
    tenantDb: () => tenantDb,
    platformDb,
    provider,
    gatewayToken: () => GW,
    webhookSecret: () => WEBHOOK_SECRET,
  });
  await app.ready();
}, 180_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await app?.close();
  await coreApp?.close();
  await tenantDb?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

/** Valor por recebedor instruído ao PSP na última cobrança. */
function lastPspSplit(): Record<string, bigint> {
  const names = new Map([['koovela_platform', 'koovela'], ...[...recipients].map(([owner, ref]) => [ref, owner] as const)]);
  const { splits } = provider.createPaymentCalls.at(-1)!;
  return Object.fromEntries(splits.map((s) => [names.get(s.pspRecipientRef)!, s.amountCents.cents]));
}

async function savedParts(paymentId: string) {
  const rows = await tenantDb
    .selectFrom('payments_split_part as p')
    .innerJoin('payments_split as s', 's.id', 'p.split_id')
    .select(['p.party', 'p.amount_cents', 'p.status', 'p.professional_id', 'p.commission_rule_version_id'])
    .where('s.payment_id', '=', paymentId)
    .orderBy('p.step_index')
    .execute();
  return rows.map((r) => ({
    party: String(r.party),
    amount: Number(r.amount_cents),
    status: String(r.status),
    professional: r.professional_id as string | null,
    rule: r.commission_rule_version_id as string | null,
  }));
}

const commissionParts = async (paymentId: string) =>
  (await savedParts(paymentId)).filter((p) => p.party === 'professional');

async function pay(url: string, payload: Record<string, unknown> = { method: 'card', card_token: 'tok_card_ok' }) {
  return app.inject({ method: 'POST', url, headers: consumerHeaders(`k-${randomUUID()}`), payload });
}

const payAppointment = (id: string, payload?: Record<string, unknown>) =>
  pay(`/v1/consumer/appointments/${id}/payments`, payload);

async function approvePix(paymentId: string, pspFeeCents: Cents) {
  const payment = await tenantDb
    .selectFrom('payments_payment')
    .select('psp_payment_ref')
    .where('id', '=', paymentId)
    .executeTakeFirstOrThrow();
  const raw = JSON.stringify({
    id: `evt_${randomUUID()}`,
    type: 'payment.approved',
    occurredAt: new Date().toISOString(),
    payload: { tenantId: TENANT, paymentId, pspPaymentRef: String(payment.psp_payment_ref), pspFeeCents },
  });
  return app.inject({
    method: 'POST',
    url: '/v1/webhooks/psp/fake',
    headers: {
      'content-type': 'application/json',
      'x-psp-signature': createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex'),
    },
    payload: raw,
  });
}

// Taxas do teste: 5% mais R$ 1,00 por agendamento.
describe('comissão no split do pagamento (REQ-PAG-043, D68)', () => {
  it('pagamento integral: o colaborador verificado recebe a comissão com a regra e o desconto congelados', async () => {
    const id = seedAppointment({
      professionalId: VERIFIED,
      items: [{ ...cut, full_price_cents: 12_000, discount_cents: 2_000 }],
    });
    const res = await payAppointment(id);
    expect(res.statusCode, res.body).toBe(201);
    expect(quotes.at(-1)).toEqual({
      professional_id: VERIFIED,
      service_id: CUT,
      at: PRICED_AT,
      full_price: { amount_cents: 12_000, currency: 'BRL' },
      discount: { amount_cents: 2_000, currency: 'BRL' },
      rule_version_id: RULE_CUT,
      settings_version_id: SETTINGS,
    });
    expect(lastPspSplit()).toEqual({ koovela: 600n, [VERIFIED]: 4_000n, [BEAUTY]: 5_400n });
    expect(await commissionParts(res.json().payment_id)).toEqual([
      { party: 'professional', amount: 4_000, status: 'settled', professional: VERIFIED, rule: RULE_CUT },
    ]);
  });

  it('sinal online e restante: cada pagamento leva a comissão proporcional', async () => {
    const id = seedAppointment({ professionalId: VERIFIED, dueCents: 3_000 });
    const deposit = await payAppointment(id);
    expect(deposit.statusCode, deposit.body).toBe(201);
    expect(lastPspSplit()).toEqual({ koovela: 250n, [VERIFIED]: 1_200n, [BEAUTY]: 1_550n });

    const request = await createPaymentRequest(tenantDb, {
      tenantId: TENANT,
      appointmentId: id,
      consumerId: CONSUMER,
      kind: 'remainder',
      amountCents: 7_000n,
      actor: { id: ADMIN_1, profile: 'owner', ip: '127.0.0.1', requestId: randomUUID(), correlationId: randomUUID() },
    });
    const rest = await pay(`/v1/consumer/payment-requests/${request.request_id}/payments`);
    expect(rest.statusCode, rest.body).toBe(201);
    expect(lastPspSplit()).toEqual({ koovela: 450n, [VERIFIED]: 2_800n, [BEAUTY]: 3_750n });
  });

  it('combo: uma parte por etapa, cada uma com a sua regra, arredondada para baixo', async () => {
    const id = seedAppointment({
      professionalId: VERIFIED,
      items: [
        { ...cut, full_price_cents: 6_000, discount_cents: 600 },
        { service_id: BEARD, full_price_cents: 5_111, discount_cents: 511, rule_version_id: null },
      ],
      dueCents: 3_333,
    });
    const res = await payAppointment(id);
    expect(res.statusCode, res.body).toBe(201);
    // 40% de 5.400 = 2.160 e 33,33% de 4.600 = 1.533; vezes 3.333 / 10.000.
    expect(await commissionParts(res.json().payment_id)).toEqual([
      expect.objectContaining({ amount: 719, rule: RULE_CUT }),
      expect.objectContaining({ amount: 510, rule: RULE_BEARD }),
    ]);
    expect(quotes.at(-1)).not.toHaveProperty('rule_version_id');
  });

  it('sem recebedor verificado, a comissão fica no negócio, pendente, e é liberada na verificação', async () => {
    const res = await payAppointment(seedAppointment({ professionalId: UNVERIFIED }));
    expect(res.statusCode, res.body).toBe(201);
    expect(lastPspSplit()).toEqual({ koovela: 600n, [BEAUTY]: 9_400n });
    const paymentId = res.json().payment_id as string;
    expect(await commissionParts(paymentId)).toEqual([
      expect.objectContaining({ amount: 4_000, status: 'pending_professional', professional: UNVERIFIED }),
    ]);

    await applyPayeeWebhookState(tenantDb, {
      tenantId: TENANT,
      pspRecipientRef: recipients.get(UNVERIFIED)!,
      state: 'active',
      correlationId: randomUUID(),
      releasePendingSplits: true,
    });
    expect(await commissionParts(paymentId)).toEqual([
      expect.objectContaining({ amount: 4_000, status: 'settled', professional: UNVERIFIED }),
    ]);
  });

  it('Pix aprovado depois: usa a comissão gravada no checkout, e o estabelecimento absorve a taxa do PSP', async () => {
    const res = await payAppointment(seedAppointment({ professionalId: VERIFIED }), { method: 'pix' });
    expect(res.statusCode, res.body).toBe(201);
    const paymentId = res.json().payment_id as string;
    const before = quotes.length;
    const webhook = await approvePix(paymentId, 150);
    expect(webhook.statusCode, webhook.body).toBe(200);
    expect(quotes).toHaveLength(before);
    const parts = await savedParts(paymentId);
    expect(parts.find((p) => p.party === 'professional')?.amount).toBe(4_000);
    expect(parts.find((p) => p.party === 'business')?.amount).toBe(5_250);
    expect(parts.reduce((sum, p) => sum + p.amount, 0)).toBe(9_850);
  });

  it('taxa do PSP maior que a sobra do estabelecimento não trava um pagamento já feito', async () => {
    const res = await payAppointment(seedAppointment({ professionalId: VERIFIED }), { method: 'pix' });
    const paymentId = res.json().payment_id as string;
    const webhook = await approvePix(paymentId, 6_000);
    expect(webhook.statusCode, webhook.body).toBe(200);
    const parts = await savedParts(paymentId);
    expect(parts.find((p) => p.party === 'professional')?.amount).toBe(3_400);
    expect(parts.reduce((sum, p) => sum + p.amount, 0)).toBe(4_000);
  });

  it('em saúde o valor online fica com o estabelecimento, sem parte do colaborador', async () => {
    const before = quotes.length;
    const res = await payAppointment(seedAppointment({ professionalId: VERIFIED, businessId: HEALTH }));
    expect(res.statusCode, res.body).toBe(201);
    expect(lastPspSplit()).toEqual({ koovela: 100n, [HEALTH]: 9_900n });
    expect(quotes).toHaveLength(before);
  });

  it('sem regra de comissão na criação, cobra sem parte do colaborador', async () => {
    const id = seedAppointment({
      professionalId: VERIFIED,
      items: [{ ...cut, service_id: NO_RULE, rule_version_id: null }],
    });
    const res = await payAppointment(id);
    expect(res.statusCode, res.body).toBe(201);
    expect(lastPspSplit()).toEqual({ koovela: 600n, [BEAUTY]: 9_400n });
  });

  it('recusa com 503 antes do PSP quando a comissão não pode ser calculada', async () => {
    const calls = provider.createPaymentCalls.length;
    const expect503 = async (id: string) => {
      const res = await payAppointment(id);
      expect(res.statusCode, res.body).toBe(503);
      expect(res.json()).toMatchObject({ code: 'platform.dependency_unavailable' });
    };
    // A 009 não conseguiu montar as etapas do combo.
    await expect503(seedAppointment({ professionalId: VERIFIED, items: null }));
    // A versão congelada não existe mais na 007.
    await expect503(
      seedAppointment({ professionalId: VERIFIED, items: [{ ...cut, service_id: NO_RULE }] }),
    );
    workforceDown = true;
    try {
      await expect503(seedAppointment({ professionalId: VERIFIED }));
    } finally {
      workforceDown = false;
    }
    // Credencial da 007 ausente depois de o domínio subir.
    vi.stubEnv('WORKFORCE_SERVICE_TOKEN', '');
    try {
      await expect503(seedAppointment({ professionalId: VERIFIED }));
    } finally {
      vi.stubEnv('WORKFORCE_SERVICE_TOKEN', SERVICE_TOKEN);
    }
    expect(provider.createPaymentCalls).toHaveLength(calls);
  });
});

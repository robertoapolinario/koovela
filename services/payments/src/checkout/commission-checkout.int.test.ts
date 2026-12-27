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
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { up as upTenant0001 } from '../../migrations/0001_tenant.ts';
import { up as upPlatform0002 } from '../../migrations/0002_saved_card.ts';
import { up as upPlatform0003 } from '../../migrations/0003_platform.ts';
import { up as upTenant0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as upTenant0005 } from '../../migrations/0005_relax_split_part_checks.ts';
import { up as upTenant0006 } from '../../migrations/0006_checkout_tenant.ts';
import { up as upPlatform0007 } from '../../migrations/0007_saved_cards_and_attempts.ts';
import { up as upTenant0008 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as upPlatform0013 } from '../../migrations/0013_saved_card_consumer_ref.ts';
import { up as upTenant0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { up as upTenant0015 } from '../../migrations/0015_payment_branch.ts';
import { up as upTenant0017 } from '../../migrations/0017_payee_owner_id.ts';
import { up as upTenant0018 } from '../../migrations/0018_payment_split_context.ts';
import type { AppointmentPaymentContext, SchedulingPort } from '../clients/scheduling.ts';
import type { CommissionQuoteInput, WorkforceCommissionPort } from '../clients/workforce.ts';
import { approveFeeConfigVersion, proposeFeeConfigVersion } from '../fees/repository.ts';
import { registerCheckoutRoutes } from '../http/checkout.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';

/**
 * T023 (spec 012) — Integração checkout -> quoteCommission (007) -> PSP split -> livro financeiro:
 * - Comissão real aplicada com recebedor ativo do profissional (`settled`).
 * - Comissão sem recebedor ativo fica `pending_professional` junto ao recebedor do negócio.
 * - Desconto (fidelidade/campanha) encaminhado ao `quoteCommission` respeitando D17.
 * - Sinal online recebe comissão proporcional (D68) em bigint.
 * - Ausência de regra de comissão não bloqueia checkout (comissão 0).
 * - Invariante: Σ pspSplits === amount_cents e Σ split_parts === net_cents.
 */
const GW = 't023-gw';
const TENANT = '01900000-0000-7000-8000-0000000000a3';
const BUSINESS = '01900000-0000-7000-8000-0000000000b3';
const BRANCH = '01900000-0000-7000-8000-0000000000b4';
const CONSUMER = '01900000-0000-7000-8000-0000000000c3';
const PRO_WITH_PAYEE = '01900000-0000-7000-8000-0000000000d3';
const PRO_NO_PAYEE = '01900000-0000-7000-8000-0000000000d4';
const SVC_NORMAL = '01900000-0000-7000-8000-0000000000e3';
const SVC_NO_RULE = '01900000-0000-7000-8000-0000000000e4';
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
let proPspRef: string;
let bizPspRef: string;

const contexts = new Map<string, AppointmentPaymentContext>();
const quoteCalls: CommissionQuoteInput[] = [];
let commissionBase: 'full' | 'discounted' = 'discounted';

const scheduling: SchedulingPort = {
  getPaymentContext: async (_t, id) => contexts.get(id) ?? null,
};

const workforceCommission: WorkforceCommissionPort = {
  quoteCommission: async (input) => {
    quoteCalls.push(input);
    if (input.serviceId === SVC_NO_RULE) return null;
    const baseCents =
      commissionBase === 'full' ? input.fullPriceCents : input.fullPriceCents - input.discountCents;
    const commissionCents = (baseCents * 4_000n) / 10_000n; // 40%
    return {
      baseCents,
      commissionCents,
      ownerShareCents: baseCents - commissionCents,
      ruleVersionId: 'rule-t023-v1',
      settingsVersionId: `set-${commissionBase}`,
    };
  },
};

function headers(key: string) {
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

function seedContext(patch: Partial<AppointmentPaymentContext> = {}): string {
  const id = randomUUID();
  contexts.set(id, {
    appointment_id: id,
    business_id: BUSINESS,
    branch_id: BRANCH,
    consumer_id: CONSUMER,
    professional_id: PRO_WITH_PAYEE,
    service_id: SVC_NORMAL,
    state: 'PENDENTE_PAGAMENTO',
    amount_cents: 10_000n,
    amount_due_cents: 10_000n,
    full_price_cents: 10_000n,
    loyalty_discount_cents: 0n,
    campaign_discount_cents: 0n,
    charge_kind: 'full',
    currency: 'BRL',
    hold_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    frozen: {
      commission_rule_version_id: 'rule-t023-v1',
      commission_settings_version_id: `set-${commissionBase}`,
    },
    ...patch,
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
  await sql`CREATE DATABASE IF NOT EXISTS t023_tenant`.execute(root);
  await sql`CREATE DATABASE IF NOT EXISTS t023_platform`.execute(root);
  await root.destroy();

  tenantDb = openMigrationDb({ ...conn, database: 't023_tenant' } as never) as never;
  await sql`USE t023_tenant`.execute(tenantDb);
  for (const up of [
    upTenant0001,
    upTenant0004,
    upTenant0005,
    upTenant0006,
    upTenant0008,
    upTenant0014,
    upTenant0015,
    upTenant0017,
    upTenant0018,
  ]) {
    await up(tenantDb);
  }

  platformDb = openMigrationDb({ ...conn, database: 't023_platform' } as never) as never;
  await sql`USE t023_platform`.execute(platformDb);
  for (const up of [upPlatform0002, upPlatform0003, upPlatform0007, upPlatform0013]) {
    await up(platformDb);
  }

  const proposed = await proposeFeeConfigVersion(platformDb, {
    actorId: ADMIN_1,
    takeRateBps: 500, // 5%
    bookingFeeCents: 100n, // R$ 1,00
    idleFeeBps: 0,
    validFrom: new Date('2026-01-01T00:00:00Z'),
  });
  await approveFeeConfigVersion(platformDb, {
    approverId: ADMIN_2,
    versionId: proposed.id,
  });

  const actor = {
    id: randomUUID(),
    profile: 'owner' as const,
    ip: '127.0.0.1',
    requestId: randomUUID(),
    correlationId: randomUUID(),
  };
  const bizPayee = await registerPayee(tenantDb, new FakePaymentProvider(), {
    tenantId: TENANT,
    level: 'business',
    ownerRef: BUSINESS,
    holderKind: 'pj',
    holderName: 'Salão T023 LTDA',
    holderDocument: '12345678000199',
    bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
    actor,
  });
  bizPspRef = bizPayee.psp_recipient_ref;
  await applyPayeeWebhookState(tenantDb, {
    tenantId: TENANT,
    pspRecipientRef: bizPspRef,
    state: 'active',
    correlationId: randomUUID(),
  });

  const proPayee = await registerPayee(tenantDb, new FakePaymentProvider(), {
    tenantId: TENANT,
    level: 'professional',
    ownerRef: PRO_WITH_PAYEE,
    holderKind: 'pf',
    holderName: 'Profissional T023',
    holderDocument: '12345678909',
    bankAccount: { bank_code: '001', branch: '0001', account: '54321', type: 'checking' },
    actor: { ...actor, profile: 'professional' },
  });
  proPspRef = proPayee.psp_recipient_ref;
  await applyPayeeWebhookState(tenantDb, {
    tenantId: TENANT,
    pspRecipientRef: proPspRef,
    state: 'active',
    correlationId: randomUUID(),
  });

  provider = new SpyPaymentProvider();
  app = Fastify();
  registerCheckoutRoutes(app, {
    tenantDb: () => tenantDb,
    platformDb,
    provider,
    gatewayToken: () => GW,
    scheduling,
    workforceCommission,
  });
  await app.ready();
}, 180_000);

afterAll(async () => {
  await app?.close();
  await tenantDb?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

beforeEach(() => {
  provider.createPaymentCalls.length = 0;
  quoteCalls.length = 0;
  commissionBase = 'discounted';
});

describe('checkout com comissão real via quoteCommission (T023 / D17 / D68)', () => {
  it('cartão cheio com profissional ativo separa Koovela, profissional e negócio no PSP e no livro', async () => {
    const id = seedContext();
    const res = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${id}/payments`,
      headers: headers(`k-${id}`),
      payload: { method: 'card', card_token: 'tok_visa_ok' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const paymentId = res.json().payment_id as string;

    expect(quoteCalls).toHaveLength(1);
    expect(quoteCalls[0]).toMatchObject({
      tenantId: TENANT,
      professionalId: PRO_WITH_PAYEE,
      serviceId: SVC_NORMAL,
      fullPriceCents: 10_000n,
      discountCents: 0n,
    });

    const pspSplits = provider.createPaymentCalls[0]!.splits;
    expect(pspSplits.reduce((a, s) => a + s.amountCents.cents, 0n)).toBe(10_000n);
    expect(pspSplits.find((s) => s.pspRecipientRef === proPspRef)?.amountCents.cents).toBe(4_000n);

    const split = await tenantDb
      .selectFrom('payments_split')
      .selectAll()
      .where('payment_id', '=', paymentId)
      .executeTakeFirstOrThrow();
    const parts = await tenantDb
      .selectFrom('payments_split_part')
      .selectAll()
      .where('split_id', '=', split.id)
      .execute();

    const proPart = parts.find((p) => p.party === 'professional');
    expect(proPart).toBeDefined();
    expect(BigInt(proPart!.amount_cents)).toBe(4_000n);
    expect(proPart!.status).toBe('settled');
    expect(parts.reduce((a, p) => a + BigInt(p.amount_cents), 0n)).toBe(BigInt(split.net_cents));
  });

  it('profissional sem recebedor ativo fica pending_professional no livro e valor vai ao recebedor do negócio', async () => {
    const id = seedContext({ professional_id: PRO_NO_PAYEE });
    const res = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${id}/payments`,
      headers: headers(`k-${id}`),
      payload: { method: 'card', card_token: 'tok_visa_ok' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const paymentId = res.json().payment_id as string;

    const pspSplits = provider.createPaymentCalls[0]!.splits;
    expect(pspSplits.find((s) => s.pspRecipientRef === proPspRef)).toBeUndefined();
    expect(pspSplits.find((s) => s.pspRecipientRef === bizPspRef)?.amountCents.cents).toBe(9_400n);
    expect(pspSplits.reduce((a, s) => a + s.amountCents.cents, 0n)).toBe(10_000n);

    const split = await tenantDb
      .selectFrom('payments_split')
      .selectAll()
      .where('payment_id', '=', paymentId)
      .executeTakeFirstOrThrow();
    const parts = await tenantDb
      .selectFrom('payments_split_part')
      .selectAll()
      .where('split_id', '=', split.id)
      .execute();

    const proPart = parts.find((p) => p.party === 'professional');
    expect(proPart).toBeDefined();
    expect(BigInt(proPart!.amount_cents)).toBe(4_000n);
    expect(proPart!.status).toBe('pending_professional');
    expect(parts.reduce((a, p) => a + BigInt(p.amount_cents), 0n)).toBe(BigInt(split.net_cents));
  });

  it('respeita D17 (base full vs discounted) e D68 (comissão proporcional no sinal)', async () => {
    // Caso 1: base discounted, desconto de campanha 2000 sobre 10000 -> base 8000 -> comissão cheia 3200
    // Sinal de 2400 (30% de 8000) -> comissão proporcional = (3200 * 2400) / 8000 = 960
    commissionBase = 'discounted';
    const idDisc = seedContext({
      full_price_cents: 10_000n,
      campaign_discount_cents: 2_000n,
      amount_cents: 8_000n,
      amount_due_cents: 2_400n,
      charge_kind: 'deposit',
    });
    const resDisc = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${idDisc}/payments`,
      headers: headers(`k-${idDisc}`),
      payload: { method: 'card', card_token: 'tok_visa_ok' },
    });
    expect(resDisc.statusCode, resDisc.body).toBe(201);
    const pspDisc = provider.createPaymentCalls[0]!.splits;
    expect(pspDisc.find((s) => s.pspRecipientRef === proPspRef)?.amountCents.cents).toBe(960n);
    expect(pspDisc.reduce((a, s) => a + s.amountCents.cents, 0n)).toBe(2_400n);

    // Caso 2: base full, desconto de fidelidade 2000 sobre 10000 -> base 10000 -> comissão cheia 4000
    // Sinal de 2400 (30% de 8000) -> comissão proporcional = (4000 * 2400) / 8000 = 1200
    commissionBase = 'full';
    const idFull = seedContext({
      full_price_cents: 10_000n,
      loyalty_discount_cents: 2_000n,
      amount_cents: 8_000n,
      amount_due_cents: 2_400n,
      charge_kind: 'deposit',
    });
    const resFull = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${idFull}/payments`,
      headers: headers(`k-${idFull}`),
      payload: { method: 'card', card_token: 'tok_visa_ok' },
    });
    expect(resFull.statusCode, resFull.body).toBe(201);
    const pspFull = provider.createPaymentCalls[1]!.splits;
    expect(pspFull.find((s) => s.pspRecipientRef === proPspRef)?.amountCents.cents).toBe(1_200n);
    expect(pspFull.reduce((a, s) => a + s.amountCents.cents, 0n)).toBe(2_400n);
  });

  it('serviço sem regra de comissão conclui o checkout com comissão zero e split exato', async () => {
    const id = seedContext({ service_id: SVC_NO_RULE });
    const res = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${id}/payments`,
      headers: headers(`k-${id}`),
      payload: { method: 'card', card_token: 'tok_visa_ok' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const paymentId = res.json().payment_id as string;

    const pspSplits = provider.createPaymentCalls[0]!.splits;
    expect(pspSplits.find((s) => s.pspRecipientRef === proPspRef)).toBeUndefined();
    expect(pspSplits.reduce((a, s) => a + s.amountCents.cents, 0n)).toBe(10_000n);

    const split = await tenantDb
      .selectFrom('payments_split')
      .selectAll()
      .where('payment_id', '=', paymentId)
      .executeTakeFirstOrThrow();
    const parts = await tenantDb
      .selectFrom('payments_split_part')
      .selectAll()
      .where('split_id', '=', split.id)
      .execute();
    expect(parts.find((p) => p.party === 'professional')).toBeUndefined();
    expect(parts.reduce((a, p) => a + BigInt(p.amount_cents), 0n)).toBe(BigInt(split.net_cents));
  });
});

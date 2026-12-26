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
import { revokeRecurringConsent, saveCard } from './cards.ts';
import { recurringChargeKey } from './recurring-charge.ts';

/**
 * T088 (012 → 013; REQ-PAG-024/025, REQ-SER-003; contrato aprovado em 2026-12-26): cobrança do sinal de cada
 * ocorrência da série no cartão com consentimento recorrente, uma tentativa automática por ocorrência.
 */
const GW = 'recurring-charge-gw';
const SVC = 'payments-token-de-teste-com-32-caracteres';
const TENANT = '01900000-0000-7000-8000-0000000000e1';
const HEALTH = '01900000-0000-7000-8000-0000000000b8';
const BEAUTY = '01900000-0000-7000-8000-0000000000b9';
const BRANCH = '01900000-0000-7000-8000-0000000000b1';
const CONSUMER = '01900000-0000-7000-8000-0000000000c1';
const OTHER = '01900000-0000-7000-8000-0000000000c2';
const SERIES = '01900000-0000-7000-8000-0000000000aa';
const ADMIN_1 = '0194f3a1-0000-7000-8000-0000000000d1';
const ADMIN_2 = '0194f3a1-0000-7000-8000-0000000000d2';

class SpyPaymentProvider extends FakePaymentProvider implements PaymentProvider {
  public readonly calls: CreatePaymentInput[] = [];

  override async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    this.calls.push(input);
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
let killActive = false;
const recipients = new Map<string, string>();
const contexts = new Map<string, AppointmentPaymentContext>();
const scheduling: SchedulingPort = { getPaymentContext: async (_t, id) => contexts.get(id) ?? null };

function occurrence(patch: Partial<AppointmentPaymentContext> = {}): string {
  const id = randomUUID();
  contexts.set(id, {
    appointment_id: id,
    business_id: BEAUTY,
    branch_id: BRANCH,
    consumer_id: CONSUMER,
    state: 'PENDENTE_PAGAMENTO',
    amount_cents: 20_000n,
    amount_due_cents: 6_000n,
    charge_kind: 'deposit',
    currency: 'BRL',
    hold_expires_at: null,
    ...patch,
  });
  return id;
}

const card = async (patch: Partial<Parameters<typeof saveCard>[1]> = {}) =>
  (
    await saveCard(platformDb, {
      consumerId: CONSUMER,
      pspCardToken: 'tok_serie_ok',
      brand: 'visa',
      last4: '4242',
      expMonth: 12,
      expYear: 2099,
      consentRecurring: true,
      ...patch,
    })
  ).card_id;

const charge = (appointmentId: string, cardId: string, headers: Record<string, string> = {}) =>
  app.inject({
    method: 'POST',
    url: `/v1/internal/payments/appointments/${appointmentId}/recurring-charge`,
    headers: {
      authorization: `Bearer ${SVC}`,
      'x-tenant-id': TENANT,
      'idempotency-key': recurringChargeKey(appointmentId),
      ...headers,
    },
    payload: { saved_card_id: cardId, series_id: SERIES },
  });

const consumerPay = (appointmentId: string, payload: Record<string, unknown>) =>
  app.inject({
    method: 'POST',
    url: `/v1/consumer/appointments/${appointmentId}/payments`,
    headers: {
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
      'idempotency-key': `k-${randomUUID()}`,
    },
    payload,
  });

const paymentsOf = (appointmentId: string) =>
  tenantDb.selectFrom('payments_payment').selectAll().where('appointment_ref', '=', appointmentId).execute();

beforeAll(async () => {
  mysql = await startMysql();
  const conn = {
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  };
  const root = openMigrationDb(conn);
  await sql`CREATE DATABASE IF NOT EXISTS rec_charge_tenant`.execute(root);
  await sql`CREATE DATABASE IF NOT EXISTS rec_charge_platform`.execute(root);
  await root.destroy();

  tenantDb = openMigrationDb({ ...conn, database: 'rec_charge_tenant' } as never) as never;
  await sql`USE rec_charge_tenant`.execute(tenantDb);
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

  platformDb = openMigrationDb({ ...conn, database: 'rec_charge_platform' } as never) as never;
  await sql`USE rec_charge_platform`.execute(platformDb);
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
      holderName: 'Salao Serie LTDA',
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

  app = Fastify();
  await app.register(paymentsPlugin, {
    tenantDb: () => tenantDb,
    platformDb,
    provider,
    gatewayToken: () => GW,
    serviceToken: () => SVC,
    scheduling,
    tenancy: { isHealthBusiness: async (_t, id) => id === HEALTH },
    isPaymentsEnabled: () => true,
    isCheckoutKillActive: () => killActive,
  });
  await app.ready();
}, 180_000);

beforeEach(() => {
  provider.calls.length = 0;
});

afterAll(async () => {
  await app?.close();
  await tenantDb?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

describe('cobrança por ocorrência da série (T088)', () => {
  it('cobra o sinal da 009 no cartão autorizado, com split, evento e auditoria; repetir não cobra de novo', async () => {
    const id = occurrence();
    const cardId = await card();
    const res = await charge(id, cardId);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toEqual({
      payment_id: expect.any(String),
      state: 'approved',
      method: 'card',
      amount: { amount_cents: 6000, currency: 'BRL' },
    });

    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]).toMatchObject({ method: 'credit_card', cardToken: 'tok_serie_ok', merchantInitiated: true });
    // 5% de 6000 + 100 de taxa de agendamento para a Koovela; o resto para o negócio.
    expect(provider.calls[0]!.splits.map((s) => [s.pspRecipientRef, s.amountCents.cents])).toEqual([
      ['koovela_platform', 400n],
      [recipients.get(BEAUTY), 5600n],
    ]);

    const rows = await paymentsOf(id);
    expect(rows).toHaveLength(1);
    expect({ ...rows[0], amount_cents: Number(rows[0]!.amount_cents) }).toMatchObject({
      kind: 'deposit',
      state: 'approved',
      amount_cents: 6000,
      branch_id: BRANCH,
      consumer_id: CONSUMER,
      saved_card_id: cardId,
    });
    const paymentId = res.json().payment_id as string;
    const events = await tenantDb
      .selectFrom('payments_outbox')
      .select(['payload'])
      .where('event_type', '=', 'payments.payment.approved.v1')
      .execute();
    expect(events.filter((e) => JSON.stringify(e.payload).includes(paymentId))).toHaveLength(1);

    const again = await charge(id, cardId);
    expect(again.statusCode).toBe(201);
    expect(again.json()).toEqual(res.json());
    expect(provider.calls).toHaveLength(1);
    expect(await paymentsOf(id)).toHaveLength(1);

    // O registro de auditoria sai pela outbox do tenant (003): um só, com a série de origem.
    const outbox = await tenantDb.selectFrom('payments_outbox').select(['payload']).execute();
    const audit = outbox
      .map((o) => JSON.stringify(o.payload))
      .filter((p) => p.includes('internal.payments.recurring_charge.create') && p.includes(paymentId));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toContain(SERIES);
  });

  it('em saúde a Koovela recebe só a taxa de agendamento (REQ-PAG-046)', async () => {
    const res = await charge(occurrence({ business_id: HEALTH }), await card());
    expect(res.statusCode, res.body).toBe(201);
    expect(provider.calls[0]!.splits.map((s) => s.amountCents.cents)).toEqual([100n, 5900n]);
  });

  it('recusas automáticas respondem failed, não se repetem e não contam no limite do consumidor (REQ-PAG-025)', async () => {
    const refused = await card({ pspCardToken: 'tok_refuse' });
    const ids = Array.from({ length: 6 }, () => occurrence());
    for (const id of ids) {
      const res = await charge(id, refused);
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json().state).toBe('failed');
    }
    expect(provider.calls).toHaveLength(6);
    expect((await charge(ids[0]!, refused)).json().state).toBe('failed');
    expect(provider.calls).toHaveLength(6);

    // Outro cartão na mesma ocorrência seria uma segunda tentativa automática.
    const second = await charge(ids[0]!, await card());
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe('payments.idempotency_conflict');
    expect(provider.calls).toHaveLength(6);

    expect(await platformDb.selectFrom('payments_card_attempt').selectAll().execute()).toEqual([]);
    // O consumidor ainda paga a ocorrência pelo checkout normal.
    const manual = await consumerPay(ids[0]!, { method: 'card', card_token: 'tok_visa_ok' });
    expect(manual.statusCode, manual.body).toBe(201);
    expect(manual.json().state).toBe('approved');
  });

  it('sem cartão utilizável não chama o PSP', async () => {
    const revoked = await card();
    await revokeRecurringConsent(platformDb, tenantDb, {
      tenantId: TENANT,
      consumerId: CONSUMER,
      cardId: revoked,
      correlationId: randomUUID(),
    });
    const blocked = await card();
    await platformDb.updateTable('payments_saved_card').set({ blocked_at: new Date() }).where('id', '=', blocked).execute();

    const cases: [string, number, string][] = [
      [await card({ consentRecurring: false }), 403, 'payments.card_consent_required'],
      [revoked, 403, 'payments.card_consent_required'],
      [blocked, 403, 'payments.card_blocked'],
      [await card({ expMonth: 1, expYear: 2021 }), 422, 'payments.card_expired'],
      [await card({ consumerId: OTHER }), 404, 'payments.card_not_found'],
      ['crd_inexistente', 404, 'payments.card_not_found'],
    ];
    for (const [cardId, status, code] of cases) {
      const id = occurrence();
      const res = await charge(id, cardId);
      expect([res.statusCode, res.json().code]).toEqual([status, code]);
      expect(await paymentsOf(id)).toEqual([]);
    }
    expect(provider.calls).toEqual([]);
  });

  it('PSP sem resposta: unknown, e nenhuma nova cobrança enquanto não resolver', async () => {
    const cardId = await card();
    const id = occurrence();
    provider.setNextPaymentBehavior('timeout');
    const res = await charge(id, cardId);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().state).toBe('unknown');
    expect((await charge(id, cardId)).json().state).toBe('unknown');
    expect(provider.calls).toHaveLength(1);

    // Tentativa do próprio consumidor sem resposta também bloqueia a automática.
    const other = occurrence();
    provider.setNextPaymentBehavior('timeout');
    expect((await consumerPay(other, { method: 'card', card_token: 'tok_visa_ok' })).json().state).toBe('unknown');
    const blocked = await charge(other, cardId);
    expect([blocked.statusCode, blocked.json().code]).toEqual([409, 'payments.unknown_state_pending']);
    expect(provider.calls).toHaveLength(2);
  });

  it('PSP fora do ar: 503 e a mesma chave tenta de novo', async () => {
    const cardId = await card();
    const id = occurrence();
    provider.setNextPaymentBehavior('unavailable');
    const down = await charge(id, cardId);
    expect([down.statusCode, down.json().code]).toEqual([503, 'payments.psp_unavailable']);
    expect(await paymentsOf(id)).toEqual([]);
    expect((await charge(id, cardId)).json().state).toBe('approved');
  });

  it('ocorrência inexistente ou fora de PENDENTE_PAGAMENTO, chave errada, sem credencial e chave geral desligada', async () => {
    const cardId = await card();
    expect((await charge(randomUUID(), cardId)).statusCode).toBe(404);
    const confirmed = await charge(occurrence({ state: 'CONFIRMADO' }), cardId);
    expect([confirmed.statusCode, confirmed.json().code]).toEqual([409, 'payments.appointment_not_payable']);
    const id = occurrence();
    expect((await charge(id, cardId, { 'idempotency-key': `${id}:outra-chave` })).statusCode).toBe(400);
    expect((await charge(id, cardId, { authorization: 'Bearer errado' })).statusCode).toBe(401);
    killActive = true;
    try {
      expect((await charge(id, cardId)).statusCode).toBe(503);
    } finally {
      killActive = false;
    }
    expect(provider.calls).toEqual([]);
  });
});

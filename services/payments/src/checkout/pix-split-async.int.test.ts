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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { approveFeeConfigVersion, proposeFeeConfigVersion } from '../fees/repository.ts';
import { paymentsPlugin } from '../index.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';

/**
 * T023 / T028 / T029 / T072 (012):
 * - Checkout usa versão de taxas persistida em `koovela_platform.payments_fee_config_version` (fail-closed 503 sem versão ativa);
 * - Envia `splits` ao PSP somando exatamente `amount_cents` (parte Koovela + parte do estabelecimento);
 * - Persiste `payments_payment_split_context` no checkout Pix (`pending`) e, quando o webhook assíncrono
 *   aprova o Pix com `pspFeeCents` efetivo, grava `payments_split`, `payments_split_part` (Σ === bruto - pspFee)
 *   e livro financeiro com soma zero;
 * - Cartão síncrono também envia `splits` ao PSP e grava `payments_split` + `payments_split_part` no checkout.
 */
const GW = 'pix-split-async-gw';
const WEBHOOK_SECRET = 'pix-split-webhook-secret';
const TENANT = '01900000-0000-7000-8000-0000000000f1';
const BUSINESS = '01900000-0000-7000-8000-0000000000b9';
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
let businessPayeeId = '';
let businessPspRecipientRef = '';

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

function seedAppointment(amountCents: bigint): string {
  const id = randomUUID();
  contexts.set(id, {
    appointment_id: id,
    business_id: BUSINESS,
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
  await sql`CREATE DATABASE IF NOT EXISTS pix_split_tenant`.execute(root);
  await sql`CREATE DATABASE IF NOT EXISTS pix_split_platform`.execute(root);
  await root.destroy();

  tenantDb = openMigrationDb({ ...conn, database: 'pix_split_tenant' } as never) as never;
  await sql`USE pix_split_tenant`.execute(tenantDb);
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

  platformDb = openMigrationDb({ ...conn, database: 'pix_split_platform' } as never) as never;
  await sql`USE pix_split_platform`.execute(platformDb);
  for (const up of [upPlatform0002, upPlatform0003, upPlatform0007, upPlatform0013]) {
    await up(platformDb);
  }

  provider = new SpyPaymentProvider();

  const payee = await registerPayee(tenantDb, provider, {
    tenantId: TENANT,
    level: 'business',
    ownerRef: BUSINESS,
    holderKind: 'pj',
    holderName: 'Studio Split Async LTDA',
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
  businessPayeeId = payee.payee_id;
  businessPspRecipientRef = payee.psp_recipient_ref;

  app = Fastify();
  await app.register(paymentsPlugin, {
    tenantDb: () => tenantDb,
    platformDb,
    provider,
    gatewayToken: () => GW,
    webhookSecret: () => WEBHOOK_SECRET,
    scheduling,
  });
  await app.ready();
}, 180_000);

afterAll(async () => {
  await app?.close();
  await tenantDb?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

describe('split no PSP com taxas persistidas + split assíncrono do Pix (T023/T028/T029/T072)', () => {
  let approvedFeeVersionId = '';

  it('recusa checkout com 503 payments.fee_config_missing quando não há versão de taxas aprovada', async () => {
    const apptId = seedAppointment(10_000n);
    const beforeCalls = provider.createPaymentCalls.length;

    const res = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${apptId}/payments`,
      headers: consumerHeaders(`k-nofee-${apptId}`),
      payload: { method: 'pix' },
    });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ code: 'payments.fee_config_missing' });
    expect(provider.createPaymentCalls.length).toBe(beforeCalls);
  });

  it('checkout Pix envia splits ao PSP somando amount_cents, salva contexto e webhook assíncrono grava split com taxa efetiva do PSP e journal soma zero', async () => {
    // Publica e aprova versão de taxas: take_rate = 500 bps (5%), booking_fee = 100 centavos (R$ 1,00)
    const proposed = await proposeFeeConfigVersion(platformDb, {
      takeRateBps: 500,
      bookingFeeCents: 100n,
      idleFeeBps: 0,
      validFrom: new Date('2026-01-01T00:00:00.000Z'),
      actorId: ADMIN_1,
    });
    const approved = await approveFeeConfigVersion(platformDb, {
      versionId: proposed.id,
      approverId: ADMIN_2,
    });
    approvedFeeVersionId = approved.id;

    // 1. Checkout Pix de R$ 100,00 (10000 centavos)
    const apptId = seedAppointment(10_000n);
    const checkoutRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${apptId}/payments`,
      headers: consumerHeaders(`k-pix-${apptId}`),
      payload: { method: 'pix' },
    });
    expect(checkoutRes.statusCode, checkoutRes.body).toBe(201);
    const checkoutBody = checkoutRes.json();
    expect(checkoutBody).toMatchObject({
      state: 'pending',
      method: 'pix',
      amount: { amount_cents: 10_000, currency: 'BRL' },
    });

    // Verifica que o PaymentProvider recebeu splits (Koovela = 500 + 100 = 600; estabelecimento = 9400; soma = 10000)
    const lastCall = provider.createPaymentCalls.at(-1)!;
    expect(lastCall.method).toBe('pix');
    expect(lastCall.splits).toHaveLength(2);
    const koovelaRule = lastCall.splits.find((s) => s.pspRecipientRef === 'koovela_platform');
    const businessRule = lastCall.splits.find((s) => s.pspRecipientRef === businessPspRecipientRef);
    expect(koovelaRule?.amountCents.cents).toBe(600n);
    expect(businessRule?.amountCents.cents).toBe(9400n);
    const splitSum = lastCall.splits.reduce((acc, s) => acc + s.amountCents.cents, 0n);
    expect(splitSum).toBe(10_000n);

    // Verifica persistência de payments_payment_split_context com o pagamento pending
    const paymentId = checkoutBody.payment_id as string;
    const paymentRowBefore = await tenantDb
      .selectFrom('payments_payment')
      .select(['id', 'state', 'psp_payment_ref'])
      .where('id', '=', paymentId)
      .executeTakeFirstOrThrow();
    expect(paymentRowBefore.state).toBe('pending');
    expect(paymentRowBefore.psp_payment_ref).toBeTruthy();

    const ctxRow = await tenantDb
      .selectFrom('payments_payment_split_context')
      .select(['payment_id', 'context_json'])
      .where('payment_id', '=', paymentId)
      .executeTakeFirstOrThrow();
    const savedCtx =
      typeof ctxRow.context_json === 'string' ? JSON.parse(ctxRow.context_json) : ctxRow.context_json;
    expect(savedCtx).toMatchObject({
      feeConfigVersionId: approvedFeeVersionId,
      takeRateBps: 500,
      bookingFeeCents: '100',
      businessPayeeId,
    });

    // Ainda não há split antes da aprovação do Pix
    const splitsBefore = await tenantDb
      .selectFrom('payments_split')
      .select(['id'])
      .where('payment_id', '=', paymentId)
      .execute();
    expect(splitsBefore).toHaveLength(0);

    // 2. Dispara webhook assíncrono de aprovação do Pix com taxa efetiva do PSP = 150 centavos
    const webhookPayload = {
      id: `evt_pix_approve_${randomUUID()}`,
      type: 'payment.approved',
      occurredAt: new Date().toISOString(),
      payload: {
        tenantId: TENANT,
        paymentId,
        pspPaymentRef: String(paymentRowBefore.psp_payment_ref),
        pspFeeCents: 150,
      },
    };
    const rawWebhook = JSON.stringify(webhookPayload);
    const signature = createHmac('sha256', WEBHOOK_SECRET).update(rawWebhook).digest('hex');

    const whRes = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: {
        'content-type': 'application/json',
        'x-psp-signature': signature,
      },
      payload: rawWebhook,
    });
    expect(whRes.statusCode, whRes.body).toBe(200);
    expect(whRes.json()).toMatchObject({ ok: true, deduplicated: false });

    // 3. Confirma pagamento aprovado com psp_fee_cents efetivo
    const paymentRowAfter = await tenantDb
      .selectFrom('payments_payment')
      .select(['state', 'amount_cents', 'psp_fee_cents'])
      .where('id', '=', paymentId)
      .executeTakeFirstOrThrow();
    expect(paymentRowAfter.state).toBe('approved');
    expect(BigInt(paymentRowAfter.amount_cents)).toBe(10_000n);
    expect(BigInt(paymentRowAfter.psp_fee_cents)).toBe(150n);

    // 4. Confirma payments_split e payments_split_part com config_version_id e Σ partes === bruto - pspFee (9850)
    const splitRow = await tenantDb
      .selectFrom('payments_split')
      .select(['id', 'fee_config_version_id', 'net_cents'])
      .where('payment_id', '=', paymentId)
      .executeTakeFirstOrThrow();
    expect(splitRow.fee_config_version_id).toBe(approvedFeeVersionId);
    expect(BigInt(splitRow.net_cents)).toBe(9850n);

    const parts = await tenantDb
      .selectFrom('payments_split_part')
      .select(['party', 'payee_id', 'amount_cents', 'status'])
      .where('split_id', '=', splitRow.id)
      .execute();

    const byParty = new Map(parts.map((p) => [String(p.party), BigInt(p.amount_cents)]));
    expect(byParty.get('koovela_take')).toBe(500n);
    expect(byParty.get('koovela_booking_fee')).toBe(100n);
    expect(byParty.get('business')).toBe(9250n);
    const partsTotal = parts.reduce((acc, p) => acc + BigInt(p.amount_cents), 0n);
    expect(partsTotal).toBe(9850n);

    // 5. Confirma livro financeiro balanceado (soma zero)
    const journalRow = await tenantDb
      .selectFrom('payments_journal')
      .select(['id', 'kind'])
      .where('reference_id', '=', paymentId)
      .executeTakeFirstOrThrow();
    expect(journalRow.kind).toBe('payment_approved');

    const postings = await tenantDb
      .selectFrom('payments_posting')
      .select(['account_code', 'amount_cents'])
      .where('journal_id', '=', journalRow.id)
      .execute();
    expect(postings.length).toBeGreaterThanOrEqual(2);
    const postingSum = postings.reduce((acc, p) => acc + BigInt(p.amount_cents), 0n);
    expect(postingSum).toBe(0n);
  });

  it('cartão síncrono envia splits ao PSP e grava payments_split e payments_split_part no checkout', async () => {
    const apptId = seedAppointment(8000n);
    const res = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${apptId}/payments`,
      headers: consumerHeaders(`k-card-${apptId}`),
      payload: { method: 'card', card_token: 'tok_visa_split_ok' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({
      state: 'approved',
      method: 'card',
      amount: { amount_cents: 8000, currency: 'BRL' },
    });

    // Verifica splits enviados ao PSP: take_rate 5% de 8000 = 400 + booking_fee 100 = 500; negócio = 7500
    const cardCall = provider.createPaymentCalls.at(-1)!;
    expect(cardCall.method).toBe('credit_card');
    expect(cardCall.splits.find((s) => s.pspRecipientRef === 'koovela_platform')?.amountCents.cents).toBe(500n);
    expect(cardCall.splits.find((s) => s.pspRecipientRef === businessPspRecipientRef)?.amountCents.cents).toBe(7500n);

    // Split já persistido sincronamente na aprovação do cartão
    const splitRow = await tenantDb
      .selectFrom('payments_split')
      .select(['id', 'fee_config_version_id', 'net_cents'])
      .where('payment_id', '=', body.payment_id)
      .executeTakeFirstOrThrow();
    expect(splitRow.fee_config_version_id).toBe(approvedFeeVersionId);
    expect(BigInt(splitRow.net_cents)).toBe(8000n);

    const parts = await tenantDb
      .selectFrom('payments_split_part')
      .select(['party', 'amount_cents'])
      .where('split_id', '=', splitRow.id)
      .execute();
    const byParty = new Map(parts.map((p) => [String(p.party), BigInt(p.amount_cents)]));
    expect(byParty.get('koovela_take')).toBe(400n);
    expect(byParty.get('koovela_booking_fee')).toBe(100n);
    expect(byParty.get('business')).toBe(7500n);

    // Journal soma zero
    const journalRow = await tenantDb
      .selectFrom('payments_journal')
      .select(['id'])
      .where('reference_id', '=', body.payment_id)
      .executeTakeFirstOrThrow();
    const postings = await tenantDb
      .selectFrom('payments_posting')
      .select(['amount_cents'])
      .where('journal_id', '=', journalRow.id)
      .execute();
    expect(postings.reduce((acc, p) => acc + BigInt(p.amount_cents), 0n)).toBe(0n);
  });
});

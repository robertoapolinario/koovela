import { createHmac, randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { AppError } from '@koovela/platform-errors';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import Fastify from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as upTenant0001 } from '../../migrations/0001_tenant.ts';
import { up as upPlatform0002 } from '../../migrations/0002_saved_card.ts';
import { up as upTenant0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as upTenant0005 } from '../../migrations/0006_checkout_tenant.ts';
import { up as upPlatform0006 } from '../../migrations/0007_saved_cards_and_attempts.ts';
import { up as upPlatform0013 } from '../../migrations/0013_saved_card_consumer_ref.ts';
import { up as upTenant0007 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as upTenant0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { up as upTenant0017 } from '../../migrations/0017_payee_owner_id.ts';
import { createPaymentWebhookEventHandler, registerWebhookRoutes } from '../http/webhooks.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { createKyselyWebhookStore } from '../webhooks/kysely-stores.ts';
import { IdempotencyConflictError } from '../webhooks/receiver.ts';
import { MAX_PIX_TTL_SECONDS, payAppointment } from './checkout.ts';
import { handlePaymentApproved } from './on-approved.ts';

const TENANT_A = '01900000-0000-7000-8000-000000000001';
const TENANT_B = '01900000-0000-7000-8000-000000000002';
const BIZ_ACTIVE = 'biz_active_00000000000001';
const BIZ_NO_PAYEE = 'biz_nopayee_0000000000001';
const CONSUMER_1 = 'con_000001_0000001_0000001';
const CONSUMER_LIMIT = 'con_000002_0000002_0000002';

const actor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'owner' as const,
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tenantDbA: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tenantDbB: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;

async function applyTenantMigrations(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
): Promise<void> {
  await upTenant0001(db);
  await upTenant0004(db);
  await upTenant0005(db);
  await upTenant0007(db);
  await upTenant0014(db);
  await upTenant0017(db);
}

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  });
  await sql`CREATE DATABASE IF NOT EXISTS test_checkout_a`.execute(root);
  await sql`CREATE DATABASE IF NOT EXISTS test_checkout_b`.execute(root);
  await sql`CREATE DATABASE IF NOT EXISTS test_checkout_platform`.execute(root);
  await root.destroy();

  tenantDbA = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'test_checkout_a',
  } as never) as never;
  await sql`USE test_checkout_a`.execute(tenantDbA);
  await applyTenantMigrations(tenantDbA);

  tenantDbB = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'test_checkout_b',
  } as never) as never;
  await sql`USE test_checkout_b`.execute(tenantDbB);
  await applyTenantMigrations(tenantDbB);

  platformDb = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'test_checkout_platform',
  } as never) as never;
  await sql`USE test_checkout_platform`.execute(platformDb);
  await upPlatform0002(platformDb);
  await upPlatform0006(platformDb);
  await upPlatform0013(platformDb);

  // Register and activate business payee for BIZ_ACTIVE on Tenant A.
  const seedProvider = new FakePaymentProvider();
  const payee = await registerPayee(tenantDbA, seedProvider, {
    tenantId: TENANT_A,
    level: 'business',
    ownerRef: BIZ_ACTIVE,
    holderKind: 'pj',
    holderName: 'Salão Checkout LTDA',
    holderDocument: '12345678000199',
    bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
    actor,
  });
  await applyPayeeWebhookState(tenantDbA, {
    tenantId: TENANT_A,
    pspRecipientRef: payee.psp_recipient_ref,
    state: 'active',
    correlationId: randomUUID(),
  });
}, 120_000);

afterAll(async () => {
  await tenantDbA?.destroy();
  await tenantDbB?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

describe('US2 — Checkout, Webhooks & Late-Payment Auto-Refund (T026, MySQL Testcontainers)', () => {
  it('Pix TTL é limitado ao menor entre o hold restante e 30 minutos (REQ-PAG-021)', async () => {
    const provider = new FakePaymentProvider();
    const now = new Date('2026-12-16T12:00:00.000Z');

    // Hold de 10 minutos -> Pix expira em 10 minutos.
    const shortHold = new Date(now.getTime() + 600_000);
    const shortPix = await payAppointment(
      { tenantDb: tenantDbA, platformDb, provider },
      {
        tenantId: TENANT_A,
        appointmentId: 'apt_pix001_0000001_0000001',
        businessId: BIZ_ACTIVE,
        consumerId: CONSUMER_1,
        idempotencyKey: 'pix_short_1',
        amountCents: 10_000n,
        method: 'pix',
        holdExpiresAt: shortHold,
        correlationId: randomUUID(),
        now,
      },
    );

    expect(shortPix.state).toBe('pending');
    expect(shortPix.pix?.copy_paste).toContain('br.gov.bcb.pix');
    const shortDiffSec = Math.round(
      (new Date(shortPix.pix!.expires_at).getTime() - now.getTime()) / 1000,
    );
    expect(shortDiffSec).toBeLessThanOrEqual(600);

    // Hold de 2 horas -> Pix capado em 30 minutos (1800s).
    const longHold = new Date(now.getTime() + 7_200_000);
    const longPix = await payAppointment(
      { tenantDb: tenantDbA, platformDb, provider },
      {
        tenantId: TENANT_A,
        appointmentId: 'apt_pix002_0000002_0000002',
        businessId: BIZ_ACTIVE,
        consumerId: CONSUMER_1,
        idempotencyKey: 'idem-pix-long-1',
        amountCents: 15_000n,
        method: 'pix',
        holdExpiresAt: longHold,
        correlationId: randomUUID(),
        now,
      },
    );

    const longDiffSec = Math.round(
      (new Date(longPix.pix!.expires_at).getTime() - now.getTime()) / 1000,
    );
    expect(longDiffSec).toBeLessThanOrEqual(MAX_PIX_TTL_SECONDS);
  });

  it('Idempotency-Key faz replay sem cobrar duas vezes e rejeita conflito de payload', async () => {
    const provider = new FakePaymentProvider();
    const input = {
      tenantId: TENANT_A,
      appointmentId: 'apt_idm001_0000001_0000001',
      businessId: BIZ_ACTIVE,
      consumerId: CONSUMER_1,
      idempotencyKey: 'idem-replay-key-1',
      amountCents: 8_000n,
      method: 'pix' as const,
      correlationId: randomUUID(),
    };

    const first = await payAppointment({ tenantDb: tenantDbA, platformDb, provider }, input);
    const second = await payAppointment({ tenantDb: tenantDbA, platformDb, provider }, input);

    expect(second.payment_id).toBe(first.payment_id);
    expect(second.replayed).toBe(true);

    // Different amount with same Idempotency-Key must throw IdempotencyConflictError.
    await expect(
      payAppointment(
        { tenantDb: tenantDbA, platformDb, provider },
        { ...input, amountCents: 9_000n },
      ),
    ).rejects.toThrow(IdempotencyConflictError);
  });

  it('webhook payment.approved aprova Pix, grava journal balanceado, enfileira payments.payment.approved.v1 (sem PII) e protege contra out-of-order', async () => {
    const provider = new FakePaymentProvider();
    const pix = await payAppointment(
      { tenantDb: tenantDbA, platformDb, provider },
      {
        tenantId: TENANT_A,
        appointmentId: 'apt_whk001_0000001_0000001',
        businessId: BIZ_ACTIVE,
        consumerId: CONSUMER_1,
        idempotencyKey: 'idem-webhook-pix-1',
        amountCents: 20_000n,
        method: 'pix',
        correlationId: randomUUID(),
      },
    );

    const app = Fastify();
    const webhookSecret = 'whsec-test-checkout';
    registerWebhookRoutes(app, {
      provider,
      store: createKyselyWebhookStore(tenantDbA),
      webhookSecret: () => webhookSecret,
      onEvent: createPaymentWebhookEventHandler({
        tenantDb: tenantDbA,
        provider,
        resolveTenantId: () => TENANT_A,
      }),
    });

    const eventBody = {
      id: `ev-approve-${randomUUID()}`,
      type: 'payment.approved',
      occurredAt: '2026-12-16T12:05:00.000Z',
      payload: {
        pspPaymentRef: pix.psp_payment_ref,
        pspFeeCents: 350,
      },
    };
    const sig = createHmac('sha256', webhookSecret).update(JSON.stringify(eventBody)).digest('hex');

    const res1 = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: { 'x-psp-signature': sig },
      payload: eventBody,
    });
    expect(res1.statusCode).toBe(200);
    expect(res1.json().deduplicated).toBe(false);

    // Verify DB state and psp_fee_cents.
    const paymentRow = await tenantDbA
      .selectFrom('payments_payment')
      .select(['state', 'psp_fee_cents'])
      .where('id', '=', pix.payment_id)
      .executeTakeFirstOrThrow();
    expect(paymentRow.state).toBe('approved');
    expect(BigInt(paymentRow.psp_fee_cents)).toBe(350n);

    // Verify balanced journal entry (sum === 0n).
    const journal = await tenantDbA
      .selectFrom('payments_journal')
      .select(['id', 'kind'])
      .where('reference_id', '=', pix.payment_id)
      .executeTakeFirstOrThrow();
    expect(journal.kind).toBe('payment_approved');
    const postings = await tenantDbA
      .selectFrom('payments_posting')
      .select(['amount_cents'])
      .where('journal_id', '=', journal.id)
      .execute();
    const postingSum = postings.reduce((acc, p) => acc + BigInt(p.amount_cents), 0n);
    expect(postingSum).toBe(0n);

    // Verify outbox event `payments.payment.approved.v1` with zero PII.
    const outboxRows = await tenantDbA
      .selectFrom('payments_outbox')
      .select(['event_type', 'payload'])
      .where('event_type', '=', 'payments.payment.approved.v1')
      .execute();
    const matched = outboxRows.find((r) => {
      const p = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
      return p.data?.payment_id === pix.payment_id;
    });
    expect(matched).toBeDefined();
    const rawPayloadStr =
      typeof matched!.payload === 'string' ? matched!.payload : JSON.stringify(matched!.payload);
    expect(rawPayloadStr).not.toContain('cpf');
    expect(rawPayloadStr).not.toContain('pan');
    expect(rawPayloadStr).not.toContain('cvv');

    // Duplicate webhook with same psp_event_id is deduplicated.
    const res2 = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: { 'x-psp-signature': sig },
      payload: eventBody,
    });
    expect(res2.statusCode).toBe(200);
    expect(res2.json().deduplicated).toBe(true);

    // Out-of-order guard: simulate refunded state, then send another approved event -> must NOT regress.
    await tenantDbA
      .updateTable('payments_payment')
      .set({ state: 'refunded' })
      .where('id', '=', pix.payment_id)
      .execute();

    const lateGuard = await handlePaymentApproved(
      { tenantDb: tenantDbA, provider },
      {
        tenantId: TENANT_A,
        paymentId: pix.payment_id,
        pspPaymentRef: pix.psp_payment_ref!,
        occurredAt: new Date('2026-12-16T12:10:00.000Z'),
        correlationId: randomUUID(),
      },
    );
    expect(lateGuard.outcome).toBe('ignored_out_of_order');

    const afterGuard = await tenantDbA
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', pix.payment_id)
      .executeTakeFirstOrThrow();
    expect(afterGuard.state).toBe('refunded');

    await app.close();
  });

  it('pagamento tardio após agendamento EXPIRADO aciona estorno automático com origin=expiry e evento payments.refund.succeeded.v1 (REQ-PAG-023)', async () => {
    const provider = new FakePaymentProvider();
    const pix = await payAppointment(
      { tenantDb: tenantDbA, platformDb, provider },
      {
        tenantId: TENANT_A,
        appointmentId: 'apt_exp001_0000001_0000001',
        businessId: BIZ_ACTIVE,
        consumerId: CONSUMER_1,
        idempotencyKey: 'idem-late-pix-1',
        amountCents: 12_000n,
        method: 'pix',
        correlationId: randomUUID(),
      },
    );

    const outcome = await handlePaymentApproved(
      {
        tenantDb: tenantDbA,
        provider,
        isAppointmentExpired: async () => true,
      },
      {
        tenantId: TENANT_A,
        paymentId: pix.payment_id,
        pspPaymentRef: pix.psp_payment_ref!,
        occurredAt: new Date(),
        correlationId: randomUUID(),
      },
    );

    expect(outcome.outcome).toBe('late_refunded');

    const refundRow = await tenantDbA
      .selectFrom('payments_refund')
      .select(['id', 'origin', 'state', 'amount_cents', 'idempotency_key'])
      .where('payment_id', '=', pix.payment_id)
      .executeTakeFirstOrThrow();
    expect(refundRow.origin).toBe('expiry');
    expect(refundRow.state).toBe('settled');
    expect(BigInt(refundRow.amount_cents)).toBe(12_000n);
    expect(refundRow.idempotency_key).toBe(`late_refund:${pix.payment_id}`);

    const paymentRow = await tenantDbA
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', pix.payment_id)
      .executeTakeFirstOrThrow();
    expect(paymentRow.state).toBe('refunded');

    const refundEvents = await tenantDbA
      .selectFrom('payments_outbox')
      .select(['event_type', 'payload'])
      .where('event_type', '=', 'payments.refund.succeeded.v1')
      .execute();
    const foundEvent = refundEvents.find((r) => {
      const p = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
      return p.data?.payment_id === pix.payment_id && p.data?.origin === 'expiry';
    });
    expect(foundEvent).toBeDefined();
  });

  it('6ª tentativa de cartão após 5 recusas em 1h retorna 429 payments.card_attempts_limited (REQ-PAG-025)', async () => {
    const provider = new FakePaymentProvider();
    const now = new Date('2026-12-16T14:00:00.000Z');

    for (let i = 1; i <= 5; i += 1) {
      const res = await payAppointment(
        { tenantDb: tenantDbA, platformDb, provider },
        {
          tenantId: TENANT_A,
          appointmentId: `apt_ref00${i}_0000001_0000001`,
          businessId: BIZ_ACTIVE,
          consumerId: CONSUMER_LIMIT,
          idempotencyKey: `idem-card-refuse-${i}`,
          amountCents: 5_000n,
          method: 'card',
          cardToken: 'tok_refuse',
          deviceHash: 'dev_hash_limit_test',
          ipHash: 'ip_hash_limit_test',
          correlationId: randomUUID(),
          now,
        },
      );
      expect(res.state).toBe('failed');
    }

    await expect(
      payAppointment(
        { tenantDb: tenantDbA, platformDb, provider },
        {
          tenantId: TENANT_A,
          appointmentId: 'apt_ref006_0000001_0000001',
          businessId: BIZ_ACTIVE,
          consumerId: CONSUMER_LIMIT,
          idempotencyKey: 'idem-card-refuse-6',
          amountCents: 5_000n,
          method: 'card',
          cardToken: 'tok_valid',
          deviceHash: 'dev_hash_limit_test',
          ipHash: 'ip_hash_limit_test',
          correlationId: randomUUID(),
          now,
        },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AppError &&
        err.status === 429 &&
        err.code === 'payments.card_attempts_limited',
    );
  });

  it('serviço gratuito (amountCents === 0n) aprova sem chamar PSP e sem split', async () => {
    const provider = new FakePaymentProvider();
    // Force provider to throw unavailable if called — proves PSP is NOT called for 0 cents.
    provider.setNextPaymentBehavior('unavailable');

    const res = await payAppointment(
      { tenantDb: tenantDbA, platformDb, provider },
      {
        tenantId: TENANT_A,
        appointmentId: 'apt_free01_0000001_0000001',
        businessId: BIZ_NO_PAYEE,
        consumerId: CONSUMER_1,
        idempotencyKey: 'idem-free-service-1',
        amountCents: 0n,
        method: 'pix',
        correlationId: randomUUID(),
      },
    );

    expect(res.state).toBe('approved');
    expect(res.amount.amount_cents).toBe(0);
    expect(res.psp_payment_ref).toBeNull();

    const splitCount = await tenantDbA
      .selectFrom('payments_split')
      .select(['id'])
      .where('payment_id', '=', res.payment_id)
      .execute();
    expect(splitCount).toHaveLength(0);
  });

  it('bloqueia pagamento online se estabelecimento não tem recebedor ativo (REQ-PAG-013)', async () => {
    const provider = new FakePaymentProvider();
    await expect(
      payAppointment(
        { tenantDb: tenantDbA, platformDb, provider },
        {
          tenantId: TENANT_A,
          appointmentId: 'apt_nop001_0000001_0000001',
          businessId: BIZ_NO_PAYEE,
          consumerId: CONSUMER_1,
          idempotencyKey: 'idem-no-payee-1',
          amountCents: 5_000n,
          method: 'pix',
          correlationId: randomUUID(),
        },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AppError &&
        err.status === 422 &&
        err.code === 'payments.online_not_allowed',
    );
  });

  it('isolamento de tenant: pagamento do tenant A não existe no tenant B (not_found)', async () => {
    const provider = new FakePaymentProvider();
    const pixA = await payAppointment(
      { tenantDb: tenantDbA, platformDb, provider },
      {
        tenantId: TENANT_A,
        appointmentId: 'apt_iso001_0000001_0000001',
        businessId: BIZ_ACTIVE,
        consumerId: CONSUMER_1,
        idempotencyKey: 'idem-iso-a-1',
        amountCents: 7_500n,
        method: 'pix',
        correlationId: randomUUID(),
      },
    );

    const resOnB = await handlePaymentApproved(
      { tenantDb: tenantDbB, provider },
      {
        tenantId: TENANT_B,
        paymentId: pixA.payment_id,
        pspPaymentRef: pixA.psp_payment_ref!,
        occurredAt: new Date(),
        correlationId: randomUUID(),
      },
    );
    expect(resOnB.outcome).toBe('not_found');
  });
});

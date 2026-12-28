import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { AppError } from '@koovela/platform-errors';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import Fastify from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { up as upTenant0001 } from '../../migrations/0001_tenant.ts';
import { up as upPlatform0002 } from '../../migrations/0002_saved_card.ts';
import { up as upTenant0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as upTenant0006 } from '../../migrations/0006_checkout_tenant.ts';
import { up as upPlatform0007 } from '../../migrations/0007_saved_cards_and_attempts.ts';
import { up as upTenant0008 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as upPlatform0013 } from '../../migrations/0013_saved_card_consumer_ref.ts';
import { up as upTenant0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { up as upTenant0015 } from '../../migrations/0015_payment_branch.ts';
import { up as upTenant0017 } from '../../migrations/0017_payee_owner_id.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { registerCheckoutRoutes } from './checkout.ts';

const GW_TOKEN = 'g'.repeat(40);
const TENANT = '01900000-0000-7000-8000-000000000001';
const BIZ = 'biz_active_00000000000001';
const BRANCH = '01900000-0000-7000-8000-0000000000br'.replace('br', 'b2');
const CONSUMER_1 = '01900000-0000-7000-8000-0000000000c1';
const CONSUMER_2 = '01900000-0000-7000-8000-0000000000c2';

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tenantDb: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  });
  await sql`CREATE DATABASE IF NOT EXISTS koovela_platform`.execute(root);
  await sql`CREATE DATABASE IF NOT EXISTS t_idem`.execute(root);
  await root.destroy();

  platformDb = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'koovela_platform',
  } as never) as never;
  await sql`USE koovela_platform`.execute(platformDb);
  tenantDb = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 't_idem',
  } as never) as never;
  await sql`USE t_idem`.execute(tenantDb);

  await upPlatform0002(platformDb);
  await upPlatform0007(platformDb);
  await upPlatform0013(platformDb);

  await upTenant0001(tenantDb);
  await upTenant0004(tenantDb);
  await upTenant0006(tenantDb);
  await upTenant0008(tenantDb);
  await upTenant0014(tenantDb);
  await upTenant0015(tenantDb);
  await upTenant0017(tenantDb);

  const payee = await registerPayee(
    tenantDb,
    new FakePaymentProvider(),
    {
      tenantId: TENANT,
      level: 'business',
      ownerRef: BIZ,
      holderKind: 'pj',
      holderName: 'Studio Bela',
      holderDocument: '12345678000199',
      bankAccount: {
        bank_code: '001',
        branch: '0001',
        account: '12345',
        type: 'checking',
      },
      actor: {
        id: '01900000-0000-7000-8000-0000000000a1',
        profile: 'owner',
        ip: '127.0.0.1',
        requestId: randomUUID(),
        correlationId: randomUUID(),
      },
    },
  );
  await applyPayeeWebhookState(tenantDb, {
    tenantId: TENANT,
    pspRecipientRef: payee.psp_recipient_ref,
    state: 'active',
    correlationId: randomUUID(),
  });
}, 120_000);

afterAll(async () => {
  await tenantDb?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

function consumerHeaders(consumerId: string, idemKey: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
    [ACTOR_HEADER]: encodeActor({
      kind: 'consumer',
      subject_id: consumerId,
      session_id: randomUUID(),
      auth_time: Math.floor(Date.now() / 1000),
      tenant_id: TENANT,
    }),
    [TENANT_HEADER]: TENANT,
    [ROLES_HEADER]: 'consumer',
    'idempotency-key': idemKey,
  };
}

describe('POST /v1/consumer/appointments/:id/pay — idempotência após pagamento (MySQL real)', () => {
  it('devolve mesmo payment_id na mesma chave sem chamar provedor; recusa outra chave (409), outro pedido (409) e outro consumidor (404)', async () => {
    const appointmentId = randomUUID();
    let apptState: 'PENDENTE_PAGAMENTO' | 'CONFIRMADO' = 'PENDENTE_PAGAMENTO';

    const provider = new FakePaymentProvider();
    const createPixSpy = vi.spyOn(provider, 'createPayment');

    const app = Fastify({ logger: false });
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof AppError) {
        return reply.status(err.status).send({ code: err.code });
      }
      return reply.status(500).send({ code: 'internal', message: err instanceof Error ? err.message : String(err) });
    });

    registerCheckoutRoutes(app, {
      tenantDb: () => tenantDb,
      platformDb,
      provider,
      gatewayToken: () => GW_TOKEN,
      scheduling: {
        getPaymentContext: async () => ({
          appointment_id: appointmentId,
          business_id: BIZ,
          branch_id: BRANCH,
          consumer_id: CONSUMER_1,
          professional_id: null,
          state: apptState,
          amount_cents: 10000n,
          amount_due_cents: 10000n,
          full_price_cents: 10000n,
          loyalty_discount_cents: 0n,
          campaign_discount_cents: 0n,
          charge_kind: 'full',
          currency: 'BRL',
          hold_expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
        }),
      },
    });
    await app.ready();

    try {
      const key1 = `idem-${randomUUID()}`;
      const key2 = `idem-${randomUUID()}`;

      // 1. Primeira tentativa com agendamento PENDENTE_PAGAMENTO -> cria cobrança Pix
      const first = await app.inject({
        method: 'POST',
        url: `/v1/consumer/appointments/${appointmentId}/payments`,
        headers: consumerHeaders(CONSUMER_1, key1),
        payload: { method: 'pix' },
      });
      expect(first.statusCode, first.body).toBe(201);
      const firstBody = first.json<{ payment_id: string }>();
      expect(firstBody.payment_id).toBeTruthy();
      expect(createPixSpy).toHaveBeenCalledTimes(1);

      // Simula que o pagamento foi aprovado e o agendamento virou CONFIRMADO
      apptState = 'CONFIRMADO';

      // (a) Mesma chave + mesmo consumidor + mesmo agendamento + mesmo pedido -> mesmo payment_id, SEM chamar provedor
      const replay = await app.inject({
        method: 'POST',
        url: `/v1/consumer/appointments/${appointmentId}/payments`,
        headers: consumerHeaders(CONSUMER_1, key1),
        payload: { method: 'pix' },
      });
      expect([200, 201]).toContain(replay.statusCode);
      expect(replay.json<{ payment_id: string }>().payment_id).toBe(firstBody.payment_id);
      expect(createPixSpy).toHaveBeenCalledTimes(1);

      // (b) Outra chave em agendamento já CONFIRMADO -> 409 payments.appointment_not_payable
      const newKey = await app.inject({
        method: 'POST',
        url: `/v1/consumer/appointments/${appointmentId}/payments`,
        headers: consumerHeaders(CONSUMER_1, key2),
        payload: { method: 'pix' },
      });
      expect(newKey.statusCode).toBe(409);
      expect(newKey.json<{ code: string }>().code).toBe('payments.appointment_not_payable');
      expect(createPixSpy).toHaveBeenCalledTimes(1);

      // (c) Mesma chave com outro pedido (card em vez de pix) -> 409 conflito
      const diffPayload = await app.inject({
        method: 'POST',
        url: `/v1/consumer/appointments/${appointmentId}/payments`,
        headers: consumerHeaders(CONSUMER_1, key1),
        payload: { method: 'card', card_token: 'tok_other' },
      });
      expect(diffPayload.statusCode).toBe(409);
      expect(diffPayload.json<{ code: string }>().code).toBe('payments.idempotency_conflict');
      expect(createPixSpy).toHaveBeenCalledTimes(1);

      // (d) Outro consumidor com a mesma chave -> 404 (nunca vaza resposta de outro consumidor)
      const otherConsumer = await app.inject({
        method: 'POST',
        url: `/v1/consumer/appointments/${appointmentId}/payments`,
        headers: consumerHeaders(CONSUMER_2, key1),
        payload: { method: 'pix' },
      });
      expect(otherConsumer.statusCode).toBe(404);
      expect(createPixSpy).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});

import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { FakePaymentProvider } from '@koovela/platform-payments';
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
import { up as upTenant0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as upTenant0006 } from '../../migrations/0006_checkout_tenant.ts';
import { up as upPlatform0007 } from '../../migrations/0007_saved_cards_and_attempts.ts';
import { up as upTenant0008 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as upPlatform0013 } from '../../migrations/0013_saved_card_consumer_ref.ts';
import { up as upTenant0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { up as upTenant0015 } from '../../migrations/0015_payment_branch.ts';
import { up as upTenant0017 } from '../../migrations/0017_payee_owner_id.ts';
import type { AppointmentPaymentContext, SchedulingPort } from '../clients/scheduling.ts';
import { registerCheckoutRoutes } from '../http/checkout.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';

/**
 * T028 (012): a rota de checkout cobra o valor que a 009 informa (sinal congelado pela política da 010 ou valor
 * cheio), grava o pagamento com a filial e recusa agendamento de outro consumidor ou fora de PENDENTE_PAGAMENTO.
 */
const GW = 'gw-secret';
const TENANT = '01900000-0000-7000-8000-0000000000a1';
// owner_ref do recebedor ainda é CHAR(26) (issue #92): o negócio do teste usa um id curto.
const BUSINESS = 'biz_t028_00000000000000001';
const BRANCH = '01900000-0000-7000-8000-0000000000b1';
const CONSUMER = '01900000-0000-7000-8000-0000000000c1';
const OTHER = '01900000-0000-7000-8000-0000000000c2';

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tenantDb: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;
const contexts = new Map<string, AppointmentPaymentContext>();
const scheduling: SchedulingPort = {
  getPaymentContext: async (_t, id) => contexts.get(id) ?? null,
};

function headers(consumerId: string, key: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW,
    'x-tenant-id': TENANT,
    [ACTOR_HEADER]: encodeActor({
      kind: 'consumer',
      subject_id: consumerId,
      tenant_id: TENANT,
      auth_time: Math.floor(Date.now() / 1000),
      session_id: randomUUID(),
    }),
    [ROLES_HEADER]: 'consumer',
    'idempotency-key': key,
  };
}

function appointment(patch: Partial<AppointmentPaymentContext> = {}): string {
  const id = randomUUID();
  contexts.set(id, {
    appointment_id: id,
    business_id: BUSINESS,
    branch_id: BRANCH,
    consumer_id: CONSUMER,
    state: 'PENDENTE_PAGAMENTO',
    amount_cents: 8000n,
    amount_due_cents: 2400n,
    charge_kind: 'deposit',
    currency: 'BRL',
    hold_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    ...patch,
  });
  return id;
}

let app: FastifyInstance;

beforeAll(async () => {
  mysql = await startMysql();
  const conn = {
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  };
  const root = openMigrationDb(conn);
  await sql`CREATE DATABASE IF NOT EXISTS t028_tenant`.execute(root);
  await sql`CREATE DATABASE IF NOT EXISTS t028_platform`.execute(root);
  await root.destroy();

  tenantDb = openMigrationDb({ ...conn, database: 't028_tenant' } as never) as never;
  await sql`USE t028_tenant`.execute(tenantDb);
  for (const up of [
    upTenant0001,
    upTenant0004,
    upTenant0006,
    upTenant0008,
    upTenant0014,
    upTenant0015,
    upTenant0017,
  ])
    await up(tenantDb);
  platformDb = openMigrationDb({ ...conn, database: 't028_platform' } as never) as never;
  await sql`USE t028_platform`.execute(platformDb);
  for (const up of [upPlatform0002, upPlatform0007, upPlatform0013]) await up(platformDb);

  const payee = await registerPayee(tenantDb, new FakePaymentProvider(), {
    tenantId: TENANT,
    level: 'business',
    ownerRef: BUSINESS,
    holderKind: 'pj',
    holderName: 'Salão T028 LTDA',
    holderDocument: '12345678000199',
    bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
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

  app = Fastify();
  registerCheckoutRoutes(app, {
    tenantDb: () => tenantDb,
    platformDb,
    provider: new FakePaymentProvider(),
    gatewayToken: () => GW,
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

const pay = (
  appointmentId: string,
  consumerId: string,
  key: string,
  payload: Record<string, unknown> = { method: 'pix' },
) =>
  app.inject({
    method: 'POST',
    url: `/v1/consumer/appointments/${appointmentId}/payments`,
    headers: headers(consumerId, key),
    payload,
  });

describe('checkout com o valor do agendamento (T028)', () => {
  it('Pix cobra o sinal congelado, grava o pagamento com a filial e repete a resposta na mesma chave', async () => {
    const id = appointment();
    const res = await pay(id, CONSUMER, `k-${id}`);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({
      state: 'pending',
      method: 'pix',
      amount: { amount_cents: 2400, currency: 'BRL' },
    });

    const row = await tenantDb
      .selectFrom('payments_payment')
      .selectAll()
      .where('appointment_ref', '=', id)
      .executeTakeFirstOrThrow();
    expect({ ...row, amount_cents: Number(row.amount_cents) }).toMatchObject({
      kind: 'deposit',
      amount_cents: 2400,
      branch_id: BRANCH,
      consumer_id: CONSUMER,
      state: 'pending',
    });
    expect(new Date(row.pix_expires_at).getTime()).toBeLessThanOrEqual(
      new Date(contexts.get(id)!.hold_expires_at!).getTime(),
    );

    const again = await pay(id, CONSUMER, `k-${id}`);
    expect(again.statusCode).toBe(201);
    expect(again.json().payment_id).toBe(res.json().payment_id);
    const count = await tenantDb
      .selectFrom('payments_payment')
      .select((eb) => eb.fn.countAll().as('n'))
      .where('appointment_ref', '=', id)
      .executeTakeFirstOrThrow();
    expect(Number(count.n)).toBe(1);
  });

  it('cartão sem sinal cobra o valor cheio e aprova', async () => {
    const id = appointment({ amount_due_cents: 8000n, charge_kind: 'full' });
    const res = await pay(id, CONSUMER, `k-${id}`, { method: 'card', card_token: 'tok_visa_ok' });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ state: 'approved', amount: { amount_cents: 8000 } });
    const row = await tenantDb
      .selectFrom('payments_payment')
      .selectAll()
      .where('appointment_ref', '=', id)
      .executeTakeFirstOrThrow();
    expect({ ...row, amount_cents: Number(row.amount_cents) }).toMatchObject({
      kind: 'full',
      amount_cents: 8000,
      state: 'approved',
      branch_id: BRANCH,
    });
  });

  it('agendamento de outro consumidor ou inexistente responde 404; fora de PENDENTE_PAGAMENTO, 409; nada é gravado', async () => {
    const mine = appointment();
    const other = await pay(mine, OTHER, `k-other-${mine}`);
    expect(other.statusCode).toBe(404);
    expect((await pay(randomUUID(), CONSUMER, `k-${randomUUID()}`)).statusCode).toBe(404);

    const confirmed = appointment({ state: 'CONFIRMADO' });
    const res = await pay(confirmed, CONSUMER, `k-${confirmed}`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'payments.appointment_not_payable' });

    const rows = await tenantDb
      .selectFrom('payments_payment')
      .select('id')
      .where('appointment_ref', 'in', [mine, confirmed])
      .execute();
    expect(rows).toHaveLength(0);
  });

  it('negócio sem recebedor ativo não cobra online (REQ-PAG-013)', async () => {
    const id = appointment({ business_id: 'biz_t028_sem_recebedor_001' });
    const res = await pay(id, CONSUMER, `k-${id}`);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: 'payments.online_not_allowed' });
  });
});

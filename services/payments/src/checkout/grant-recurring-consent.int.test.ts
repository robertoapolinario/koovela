import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import type { AppError } from '@koovela/platform-errors';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import { GrantRecurringCardConsentResponse } from '@koovela/sdk/zod/payments';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as up0002 } from '../../migrations/0002_saved_card.ts';
import { up as up0007 } from '../../migrations/0007_saved_cards_and_attempts.ts';
import { up as up0013 } from '../../migrations/0013_saved_card_consumer_ref.ts';
import { registerCheckoutRoutes } from '../http/checkout.ts';
import { findRecurringConsent, getUsableSavedCard, grantRecurringConsent, saveCard } from './cards.ts';

const GW = 'gw-secret';
let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;
let app: FastifyInstance;

beforeAll(async () => {
  mysql = await startMysql();
  const conn = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = openMigrationDb(conn);
  await sql`CREATE DATABASE IF NOT EXISTS test_grant_consent`.execute(root);
  await root.destroy();
  db = openMigrationDb(conn, 'test_grant_consent', 4) as never;
  await up0002(db as never);
  await up0007(db as never);
  await up0013(db as never);
  app = Fastify();
  app.setErrorHandler((err, _req, reply) => {
    const e = err as AppError;
    void reply.status(e.status ?? 500).send({ code: e.code });
  });
  registerCheckoutRoutes(app, {
    platformDb: db,
    tenantDb: () => {
      throw new Error('a autorização não usa o banco de um estabelecimento');
    },
    provider: new FakePaymentProvider(),
    gatewayToken: () => GW,
  } as never);
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.destroy();
  await mysql?.stop();
});

async function newCard(consumerId: string, over: Record<string, unknown> = {}): Promise<string> {
  const card = await saveCard(db, {
    consumerId,
    pspCardToken: `tok_${randomUUID()}`,
    brand: 'visa',
    last4: '4242',
    expMonth: 12,
    expYear: 2035,
    consentPurchase: true,
  } as never);
  if (Object.keys(over).length > 0) await db.updateTable('payments_saved_card').set(over).where('id', '=', card.card_id).execute();
  return card.card_id;
}

/** Como a borda entrega: o consumidor não tem estabelecimento na credencial. */
const grant = (consumerId: string, cardId: string, token = GW, op = 'grant') =>
  app.inject({
    method: 'POST',
    url: `/v1/consumer/cards/${cardId}/${op}-recurring-consent`,
    headers: {
      [GATEWAY_TOKEN_HEADER]: token,
      [ROLES_HEADER]: 'consumer',
      [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: consumerId, session_id: randomUUID(), auth_time: 0 } as never),
    },
  });

describe('autorizar cobrança recorrente em cartão já salvo (REQ-PAG-024, REQ-SER-003)', () => {
  it('sem autorização o cartão não serve para a série; depois da rota, serve, sem estabelecimento na credencial', async () => {
    const consumer = randomUUID();
    const card = await newCard(consumer);
    await expect(getUsableSavedCard(db, consumer, card, 'recurring')).rejects.toMatchObject({ code: 'payments.card_consent_required' });
    expect(await findRecurringConsent(db, consumer)).toBeNull();

    const r = await grant(consumer, card);
    expect(r.statusCode, r.body).toBe(200);
    expect(GrantRecurringCardConsentResponse.safeParse(r.json()).success).toBe(true);
    const at = (r.json() as { consent_recurring_at: string }).consent_recurring_at;
    expect(await findRecurringConsent(db, consumer)).toEqual({ saved_card_id: card, consent_recurring_at: at });
    await expect(getUsableSavedCard(db, consumer, card, 'recurring')).resolves.toMatchObject({ cardId: card });
  });

  it('repetir renova a data: a série passa a cobrar o último cartão autorizado', async () => {
    const consumer = randomUUID();
    const first = await newCard(consumer);
    const second = await newCard(consumer);
    await grantRecurringConsent(db, { consumerId: consumer, cardId: first, now: new Date('2026-12-01T10:00:00.000Z') });
    await grantRecurringConsent(db, { consumerId: consumer, cardId: second, now: new Date('2026-12-02T10:00:00.000Z') });
    expect((await findRecurringConsent(db, consumer))?.saved_card_id).toBe(second);
    expect((await grant(consumer, first)).statusCode).toBe(200);
    expect((await findRecurringConsent(db, consumer))?.saved_card_id).toBe(first);
  });

  it('autoriza de novo um cartão com a autorização revogada', async () => {
    const consumer = randomUUID();
    const card = await newCard(consumer, { consent_recurring_at: new Date('2026-12-01T10:00:00Z'), consent_recurring_revoked_at: new Date('2026-12-02T10:00:00Z') });
    expect(await findRecurringConsent(db, consumer)).toBeNull();
    expect((await grant(consumer, card)).statusCode).toBe(200);
    expect((await findRecurringConsent(db, consumer))?.saved_card_id).toBe(card);
  });

  it('o consumidor revoga sem estabelecimento na credencial, e o cartão deixa de servir para a série', async () => {
    const consumer = randomUUID();
    const card = await newCard(consumer);
    await grant(consumer, card);
    const r = await grant(consumer, card, GW, 'revoke');
    expect([r.statusCode, r.json()]).toEqual([200, { card_id: card, consent: 'recurring', revoked: true }]);
    expect(await findRecurringConsent(db, consumer)).toBeNull();
    await expect(getUsableSavedCard(db, consumer, card, 'recurring')).rejects.toMatchObject({ code: 'payments.card_consent_required' });
  });

  it('recusa cartão de outra pessoa, removido, bloqueado ou vencido, cada um com o seu código, e nada é gravado', async () => {
    const consumer = randomUUID();
    const cases: [string, string, number, string][] = [
      [randomUUID(), await newCard(consumer), 404, 'payments.card_not_found'],
      [consumer, await newCard(consumer, { removed_at: new Date() }), 404, 'payments.card_not_found'],
      [consumer, await newCard(consumer, { blocked_at: new Date() }), 403, 'payments.card_blocked'],
      [consumer, await newCard(consumer, { exp_month: 1, exp_year: 2024 }), 422, 'payments.card_expired'],
    ];
    for (const [who, card, status, code] of cases) {
      const r = await grant(who, card);
      expect([r.statusCode, r.json()]).toEqual([status, { code }]);
      const row = await db.selectFrom('payments_saved_card').select('consent_recurring_at').where('id', '=', card).executeTakeFirstOrThrow();
      expect(row.consent_recurring_at).toBeNull();
    }
    expect((await grant(consumer, await newCard(consumer), 'wrong')).statusCode).toBe(401);
  });
});

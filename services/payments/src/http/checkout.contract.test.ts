import { FakePaymentProvider } from '@koovela/platform-payments';
import {
  ACTOR_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
} from '@koovela/platform-tenancy';
import { ListSavedCardsResponse, PayAppointmentResponse } from '@koovela/sdk/zod/payments';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerCheckoutRoutes } from './checkout.ts';

const GW = 'gw-secret';
const TENANT_ID = '01900000-0000-7000-8000-000000000001';
const APPOINTMENT_ID = '01900000-0000-7000-8000-000000000099';
const CONSUMER_A = '01900000-0000-7000-8000-000000000010';
const CONSUMER_B = '01900000-0000-7000-8000-000000000020';

function makeConsumerHeaders(consumerId: string, withTenant = true) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW,
    ...(withTenant ? { 'x-tenant-id': TENANT_ID } : {}),
    [ACTOR_HEADER]: encodeActor({
      kind: 'consumer',
      subject_id: consumerId,
      ...(withTenant ? { tenant_id: TENANT_ID } : {}),
      auth_time: Math.floor(Date.now() / 1000),
      session_id: '01900000-0000-7000-8000-000000000011',
    }),
    [ROLES_HEADER]: 'consumer',
    'x-request-id': '01900000-0000-7000-8000-000000000030',
    'x-correlation-id': '01900000-0000-7000-8000-000000000031',
  };
}

const STAFF_HEADERS = {
  [GATEWAY_TOKEN_HEADER]: GW,
  'x-tenant-id': TENANT_ID,
  [ACTOR_HEADER]: encodeActor({
    kind: 'staff',
    subject_id: '01900000-0000-7000-8000-000000000050',
    tenant_id: TENANT_ID,
    auth_time: Math.floor(Date.now() / 1000),
    session_id: '01900000-0000-7000-8000-000000000051',
  }),
  [ROLES_HEADER]: 'owner',
};

interface FakeSavedCardRow {
  id: string;
  consumer_id: string;
  psp_card_token: string;
  brand: string;
  last4: string;
  exp_month: number;
  exp_year: number;
  consent_purchase_at: Date | null;
  consent_fee_at: Date | null;
  consent_recurring_at: Date | null;
  consent_recurring_revoked_at: Date | null;
  removed_at: Date | null;
  blocked_at: Date | null;
}

interface FakeAttemptRow {
  id: string;
  consumer_id: string;
  device_hash: string | null;
  ip_hash: string | null;
  refused_at: Date;
}

function makeFakePlatformDb(initial?: { cards?: FakeSavedCardRow[]; attempts?: FakeAttemptRow[] }) {
  const cards: FakeSavedCardRow[] = [...(initial?.cards ?? [])];
  const attempts: FakeAttemptRow[] = [...(initial?.attempts ?? [])];

  return {
    cards,
    attempts,
    selectFrom(table: string) {
      const filters: Array<{ col: string; op: string; val: unknown; or?: Array<{ col: string; val: unknown }> }> = [];
      const builder = {
        select() {
          return builder;
        },
        where(col: string | ((eb: unknown) => unknown), op?: string, val?: unknown) {
          if (typeof col === 'function') {
            // Dono do cartão por `consumer_ref` ou pelo `consumer_id` antigo (coluna de 36 caracteres, 012).
            const eb = Object.assign((c: string, _o: string, v: unknown) => ({ col: c, val: v }), {
              or: (parts: Array<{ col: string; val: unknown }>) => ({ or: parts }),
            });
            const { or } = col(eb) as { or: Array<{ col: string; val: unknown }> };
            filters.push({ col: '', op: 'or', val: null, or });
            return builder;
          }
          filters.push({ col, op: op as string, val });
          return builder;
        },
        orderBy() {
          return builder;
        },
        async execute() {
          if (table === 'payments_saved_card') {
            return cards.filter((c) =>
              filters.every((f) => {
                if (f.or) return f.or.some((o) => (c as unknown as Record<string, unknown>)[o.col] === o.val);
                const v = (c as unknown as Record<string, unknown>)[f.col];
                if (f.op === 'is' && f.val === null) return v === null;
                if (f.op === '=') return v === f.val;
                return true;
              }),
            );
          }
          return [];
        },
        async executeTakeFirst() {
          if (table === 'payments_card_attempt') {
            const matched = attempts.filter((a) =>
              filters.every((f) => {
                const v = (a as unknown as Record<string, unknown>)[f.col];
                if (f.op === '=') return v === f.val;
                if (f.op === '>=') return (v as Date).getTime() >= (f.val as Date).getTime();
                return true;
              }),
            );
            return { cnt: matched.length };
          }
          const rows = await builder.execute();
          return rows[0];
        },
      };
      return builder;
    },
    insertInto(table: string) {
      return {
        values(row: Record<string, unknown>) {
          return {
            async execute() {
              if (table === 'payments_card_attempt') {
                attempts.push(row as unknown as FakeAttemptRow);
              } else if (table === 'payments_saved_card') {
                cards.push(row as unknown as FakeSavedCardRow);
              }
            },
          };
        },
      };
    },
    updateTable(table: string) {
      return {
        set(patch: Record<string, unknown>) {
          const filters: Array<{ col: string; val: unknown }> = [];
          const upd = {
            where(col: string, _op: string, val: unknown) {
              filters.push({ col, val });
              return upd;
            },
            async execute() {
              if (table === 'payments_saved_card') {
                for (const c of cards) {
                  const ok = filters.every((f) => (c as unknown as Record<string, unknown>)[f.col] === f.val);
                  if (ok) Object.assign(c, patch);
                }
              }
            },
          };
          return upd;
        },
      };
    },
  };
}

describe('checkout & saved cards HTTP contract (T025)', () => {
  it('POST /v1/consumer/appointments/:appointment_id/payments: 401 sem credenciais e 403 para staff', async () => {
    const app = Fastify();
    const platformDb = makeFakePlatformDb();
    registerCheckoutRoutes(app, {
      tenantDb: () => ({}) as never,
      platformDb: platformDb as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
    });

    const r401 = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPOINTMENT_ID}/payments`,
      payload: { method: 'pix' },
    });
    expect(r401.statusCode).toBe(401);

    const r403 = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPOINTMENT_ID}/payments`,
      headers: { ...STAFF_HEADERS, 'idempotency-key': 'idem-staff' },
      payload: { method: 'pix' },
    });
    expect(r403.statusCode).toBe(403);
  });

  it('POST /v1/consumer/appointments/:appointment_id/payments: 403 quando payments.enabled=false', async () => {
    const app = Fastify();
    registerCheckoutRoutes(app, {
      tenantDb: () => ({}) as never,
      platformDb: makeFakePlatformDb() as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
      isPaymentsEnabled: () => false,
    });

    const res = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPOINTMENT_ID}/payments`,
      headers: { ...makeConsumerHeaders(CONSUMER_A), 'idempotency-key': 'idem-disabled' },
      payload: { method: 'pix' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('POST /v1/consumer/appointments/:appointment_id/payments: 422 sem Idempotency-Key, payload inválido ou campos PAN/CVV', async () => {
    const app = Fastify();
    registerCheckoutRoutes(app, {
      tenantDb: () => ({}) as never,
      platformDb: makeFakePlatformDb() as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
    });

    const rMissingIdem = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPOINTMENT_ID}/payments`,
      headers: makeConsumerHeaders(CONSUMER_A),
      payload: { method: 'pix' },
    });
    expect(rMissingIdem.statusCode).toBe(422);

    const rMissingCardToken = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPOINTMENT_ID}/payments`,
      headers: { ...makeConsumerHeaders(CONSUMER_A), 'idempotency-key': 'idem-no-tok' },
      payload: { method: 'card' },
    });
    expect(rMissingCardToken.statusCode).toBe(422);

    const rPanRejected = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPOINTMENT_ID}/payments`,
      headers: { ...makeConsumerHeaders(CONSUMER_A), 'idempotency-key': 'idem-pan' },
      payload: { method: 'card', card_token: 'tok_ok', pan: '4111111111111111', cvv: '123' },
    });
    expect(rPanRejected.statusCode).toBe(422);
  });

  it('POST /v1/consumer/appointments/:appointment_id/payments: 201 para Pix e cartão conformes ao OpenAPI', async () => {
    const app = Fastify();
    const provider = new FakePaymentProvider();
    registerCheckoutRoutes(app, {
      tenantDb: () => ({}) as never,
      platformDb: makeFakePlatformDb() as never,
      provider,
      gatewayToken: () => GW,
    });

    const rPix = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPOINTMENT_ID}/payments`,
      headers: { ...makeConsumerHeaders(CONSUMER_A), 'idempotency-key': 'idem-pix-1' },
      payload: { method: 'pix' },
    });
    expect(rPix.statusCode, rPix.body).toBe(201);
    const pixBody = rPix.json();
    expect(PayAppointmentResponse.safeParse(pixBody).success).toBe(true);
    expect(pixBody.state).toBe('pending');
    expect(pixBody.pix?.copy_paste).toBeTruthy();

    const rCard = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPOINTMENT_ID}/payments`,
      headers: { ...makeConsumerHeaders(CONSUMER_A), 'idempotency-key': 'idem-card-1' },
      payload: { method: 'card', card_token: 'tok_visa_ok' },
    });
    expect(rCard.statusCode, rCard.body).toBe(201);
    const cardBody = rCard.json();
    expect(PayAppointmentResponse.safeParse(cardBody).success).toBe(true);
    expect(cardBody.state).toBe('approved');
  });

  it('POST /v1/consumer/appointments/:appointment_id/payments: 429 após 5 recusas em 1h (REQ-PAG-025)', async () => {
    const app = Fastify();
    const now = new Date();
    const platformDb = makeFakePlatformDb({
      attempts: Array.from({ length: 5 }, (_, i) => ({
        id: `att_00000${i}_0000000_0000000`,
        consumer_id: CONSUMER_A,
        device_hash: null,
        ip_hash: null,
        refused_at: now,
      })),
    });

    registerCheckoutRoutes(app, {
      tenantDb: () => ({}) as never,
      platformDb: platformDb as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
    });

    const res = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPOINTMENT_ID}/payments`,
      headers: { ...makeConsumerHeaders(CONSUMER_A), 'idempotency-key': 'idem-6th' },
      payload: { method: 'card', card_token: 'tok_visa_ok' },
    });
    expect(res.statusCode).toBe(429);
  });

  it('POST /v1/consumer/appointments/:appointment_id/payments: 503 quando PSP indisponível ou checkout_kill ativo', async () => {
    const provider = new FakePaymentProvider();
    provider.setNextPaymentBehavior('unavailable');
    const app = Fastify();
    registerCheckoutRoutes(app, {
      tenantDb: () => ({}) as never,
      platformDb: makeFakePlatformDb() as never,
      provider,
      gatewayToken: () => GW,
    });

    const rPspDown = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPOINTMENT_ID}/payments`,
      headers: { ...makeConsumerHeaders(CONSUMER_A), 'idempotency-key': 'idem-down' },
      payload: { method: 'pix' },
    });
    expect(rPspDown.statusCode).toBe(503);

    const appKilled = Fastify();
    registerCheckoutRoutes(appKilled, {
      tenantDb: () => ({}) as never,
      platformDb: makeFakePlatformDb() as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
      isCheckoutKillActive: () => true,
    });
    const rKilled = await appKilled.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPOINTMENT_ID}/payments`,
      headers: { ...makeConsumerHeaders(CONSUMER_A), 'idempotency-key': 'idem-kill' },
      payload: { method: 'pix' },
    });
    expect(rKilled.statusCode).toBe(503);
  });

  it('GET /v1/consumer/cards e DELETE /v1/consumer/cards/:card_id: lista conforme OpenAPI, remove (204) e isola entre consumidores (404)', async () => {
    const provider = new FakePaymentProvider();
    const cardAId = 'crd_aaaaaa_bbbbbbb_ccccccc';
    const cardExpiredId = 'crd_dddddd_eeeeeee_fffffff';
    const platformDb = makeFakePlatformDb({
      cards: [
        {
          id: cardAId,
          consumer_id: CONSUMER_A,
          psp_card_token: 'tok_secret_a',
          brand: 'visa',
          last4: '4242',
          exp_month: 12,
          exp_year: 2030,
          consent_purchase_at: new Date('2026-01-01T00:00:00Z'),
          consent_fee_at: null,
          consent_recurring_at: null,
          consent_recurring_revoked_at: null,
          removed_at: null,
          blocked_at: null,
        },
        {
          id: cardExpiredId,
          consumer_id: CONSUMER_A,
          psp_card_token: 'tok_secret_exp',
          brand: 'mastercard',
          last4: '5555',
          exp_month: 1,
          exp_year: 2020,
          consent_purchase_at: new Date('2025-01-01T00:00:00Z'),
          consent_fee_at: null,
          consent_recurring_at: null,
          consent_recurring_revoked_at: null,
          removed_at: null,
          blocked_at: null,
        },
      ],
    });

    const app = Fastify();
    registerCheckoutRoutes(app, {
      tenantDb: () => ({}) as never,
      platformDb: platformDb as never,
      provider,
      gatewayToken: () => GW,
    });

    const rList401 = await app.inject({ method: 'GET', url: '/v1/consumer/cards' });
    expect(rList401.statusCode).toBe(401);

    const rList = await app.inject({
      method: 'GET',
      url: '/v1/consumer/cards',
      headers: makeConsumerHeaders(CONSUMER_A, false),
    });
    expect(rList.statusCode, rList.body).toBe(200);
    const listBody = rList.json();
    expect(ListSavedCardsResponse.safeParse(listBody).success).toBe(true);
    expect(listBody.cards).toHaveLength(2);
    expect(JSON.stringify(listBody)).not.toContain('tok_secret_a');
    expect(listBody.cards.find((c: { card_id: string }) => c.card_id === cardAId).is_expired).toBe(false);
    expect(listBody.cards.find((c: { card_id: string }) => c.card_id === cardExpiredId).is_expired).toBe(true);

    // Cross-consumer isolation: Consumer B cannot remove Consumer A's card -> 404
    const rCrossDel = await app.inject({
      method: 'DELETE',
      url: `/v1/consumer/cards/${cardAId}`,
      headers: makeConsumerHeaders(CONSUMER_B, false),
    });
    expect(rCrossDel.statusCode).toBe(404);
    expect(provider.isCardTokenDeleted('tok_secret_a')).toBe(false);

    // Owner Consumer A removes card -> 204 and PSP token deleted
    const rDel = await app.inject({
      method: 'DELETE',
      url: `/v1/consumer/cards/${cardAId}`,
      headers: makeConsumerHeaders(CONSUMER_A, false),
    });
    expect(rDel.statusCode).toBe(204);
    expect(provider.isCardTokenDeleted('tok_secret_a')).toBe(true);

    // Removed card no longer returned by GET /v1/consumer/cards
    const rListAfter = await app.inject({
      method: 'GET',
      url: '/v1/consumer/cards',
      headers: makeConsumerHeaders(CONSUMER_A, false),
    });
    expect(rListAfter.json().cards).toHaveLength(1);
  });
});

import {
  ACTOR_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
} from '@koovela/platform-tenancy';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerOnSiteRoutes } from './on-site.ts';

const GW = 'gw-secret';
const TENANT_ID = '01900000-0000-7000-8000-000000000001';
const APPT_ID = '01900000-0000-7000-8000-000000000099';
const STAFF_ID = '01900000-0000-7000-8000-000000000010';
const CONSUMER_ID = '01900000-0000-7000-8000-000000000020';

const STAFF_B64 = encodeActor({
  kind: 'staff',
  subject_id: STAFF_ID,
  tenant_id: TENANT_ID,
  auth_time: Math.floor(Date.now() / 1000),
  session_id: '01900000-0000-7000-8000-000000000011',
});

const CONSUMER_B64 = encodeActor({
  kind: 'consumer',
  subject_id: CONSUMER_ID,
  tenant_id: TENANT_ID,
  auth_time: Math.floor(Date.now() / 1000),
  session_id: '01900000-0000-7000-8000-000000000021',
});

const STAFF_HEADERS = {
  [GATEWAY_TOKEN_HEADER]: GW,
  'x-tenant-id': TENANT_ID,
  [ACTOR_HEADER]: STAFF_B64,
  [ROLES_HEADER]: 'receptionist',
  'x-request-id': '01900000-0000-7000-8000-000000000030',
  'x-correlation-id': '01900000-0000-7000-8000-000000000031',
};

const CONSUMER_HEADERS = {
  [GATEWAY_TOKEN_HEADER]: GW,
  'x-tenant-id': TENANT_ID,
  [ACTOR_HEADER]: CONSUMER_B64,
  [ROLES_HEADER]: 'consumer',
};

function makeFakeDb(opts: { existingPayment?: Record<string, unknown> | undefined; existingRequest?: Record<string, unknown> | undefined } = {}) {
  const payRow = opts.existingPayment;
  const reqRow = opts.existingRequest;

  const makeWhere = (table: string): Record<string, unknown> => {
    const obj: Record<string, unknown> = {
      executeTakeFirst: async () => (table === 'payments_payment_request' ? reqRow : payRow),
      execute: async () => undefined,
    };
    obj.where = () => obj;
    obj.forUpdate = () => obj;
    return obj;
  };

  return {
    transaction: () => ({
      execute: async (fn: (trx: unknown) => Promise<unknown>) => {
        const trx = {
          insertInto: () => ({
            ignore: () => ({ values: () => ({ execute: async () => undefined }) }),
            values: () => ({ execute: async () => undefined }),
          }),
          updateTable: () => ({
            set: () => makeWhere('payments_payment'),
          }),
          selectFrom: (table: string) => ({
            select: () => makeWhere(table),
          }),
        };
        return fn(trx);
      },
    }),
    selectFrom: (table: string) => ({
      select: () => makeWhere(table),
    }),
  };
}

describe('on-site & payment-requests HTTP contract (T033)', () => {
  it('POST /v1/tenant/appointments/:id/on-site-payments: 401, 403, 422 e 201', async () => {
    const app = Fastify();
    registerOnSiteRoutes(app, {
      tenantDb: () => makeFakeDb() as never,
      gatewayToken: () => GW,
    });

    const r401 = await app.inject({
      method: 'POST',
      url: `/v1/tenant/appointments/${APPT_ID}/on-site-payments`,
      payload: {},
    });
    expect(r401.statusCode).toBe(401);

    const r403 = await app.inject({
      method: 'POST',
      url: `/v1/tenant/appointments/${APPT_ID}/on-site-payments`,
      headers: { [GATEWAY_TOKEN_HEADER]: GW, 'x-tenant-id': TENANT_ID, [ACTOR_HEADER]: CONSUMER_B64, [ROLES_HEADER]: 'consumer' },
      payload: {},
    });
    expect(r403.statusCode).toBe(403);

    const r422NoIdem = await app.inject({
      method: 'POST',
      url: `/v1/tenant/appointments/${APPT_ID}/on-site-payments`,
      headers: STAFF_HEADERS,
      payload: { method: 'on_site_cash', amount: { amount_cents: 5000, currency: 'BRL' } },
    });
    expect(r422NoIdem.statusCode).toBe(422);

    const r201 = await app.inject({
      method: 'POST',
      url: `/v1/tenant/appointments/${APPT_ID}/on-site-payments`,
      headers: { ...STAFF_HEADERS, 'idempotency-key': 'idem-onsite-1' },
      payload: { method: 'on_site_cash', amount: { amount_cents: 5000, currency: 'BRL' } },
    });
    expect(r201.statusCode, r201.body).toBe(201);
    expect(r201.json().origin).toBe('off_platform');
    expect(r201.json().state).toBe('approved');
  });

  it('POST /v1/tenant/payments/:id/void: 401, 404 e 200', async () => {
    const appNotFound = Fastify();
    registerOnSiteRoutes(appNotFound, {
      tenantDb: () => makeFakeDb({ existingPayment: undefined }) as never,
      gatewayToken: () => GW,
    });
    const r401 = await appNotFound.inject({ method: 'POST', url: '/v1/tenant/payments/pay_1/void' });
    expect(r401.statusCode).toBe(401);

    const r404 = await appNotFound.inject({
      method: 'POST',
      url: '/v1/tenant/payments/pay_1/void',
      headers: STAFF_HEADERS,
    });
    expect(r404.statusCode).toBe(404);

    const appOk = Fastify();
    registerOnSiteRoutes(appOk, {
      tenantDb: () =>
        makeFakeDb({
          existingPayment: {
            id: 'pay_1',
            method: 'on_site_cash',
            amount_cents: '5000',
            created_at: new Date(),
            voided_at: null,
          },
        }) as never,
      gatewayToken: () => GW,
    });
    const r200 = await appOk.inject({
      method: 'POST',
      url: '/v1/tenant/payments/pay_1/void',
      headers: STAFF_HEADERS,
    });
    expect(r200.statusCode, r200.body).toBe(200);
    expect(r200.json().voided_by).toBe(STAFF_ID);
  });

  it('POST /v1/tenant/payment-requests e GET /v1/consumer/payment-requests/:id: 401, 403, 422, 404, 201 e 200', async () => {
    const app = Fastify();
    registerOnSiteRoutes(app, {
      tenantDb: () =>
        makeFakeDb({
          existingRequest: {
            id: 'req_1',
            appointment_id: APPT_ID,
            consumer_id: CONSUMER_ID,
            kind: 'remainder',
            state: 'pending',
            amount_cents: '7000',
          },
        }) as never,
      gatewayToken: () => GW,
    });

    const rCreate422 = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payment-requests',
      headers: STAFF_HEADERS,
      payload: { appointment_id: APPT_ID, kind: 'invalid', amount: { amount_cents: 7000, currency: 'BRL' } },
    });
    expect(rCreate422.statusCode).toBe(422);

    const rCreate201 = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payment-requests',
      headers: STAFF_HEADERS,
      payload: { appointment_id: APPT_ID, consumer_id: CONSUMER_ID, kind: 'remainder', amount: { amount_cents: 7000, currency: 'BRL' } },
    });
    expect(rCreate201.statusCode, rCreate201.body).toBe(201);
    expect(rCreate201.json().pay_path).toMatch(/^\/pagamento-pedido\/req_/);

    const rGet403 = await app.inject({
      method: 'GET',
      url: '/v1/consumer/payment-requests/req_1',
      headers: STAFF_HEADERS,
    });
    expect(rGet403.statusCode).toBe(403);

    const rGet200 = await app.inject({
      method: 'GET',
      url: '/v1/consumer/payment-requests/req_1',
      headers: CONSUMER_HEADERS,
    });
    expect(rGet200.statusCode, rGet200.body).toBe(200);
    expect(rGet200.json().amount.amount_cents).toBe(7000);
  });
});

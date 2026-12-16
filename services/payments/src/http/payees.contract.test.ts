import {
  ACTOR_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
} from '@koovela/platform-tenancy';
import { FakePaymentProvider } from '@koovela/platform-payments';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerPayeeRoutes } from './payees.ts';

const GW = 'gw-secret';
const TENANT_ID = '01900000-0000-7000-8000-000000000001';
const ACTOR_B64 = encodeActor({
  kind: 'staff',
  subject_id: '01900000-0000-7000-8000-000000000010',
  tenant_id: TENANT_ID,
  auth_time: Math.floor(Date.now() / 1000),
  session_id: '01900000-0000-7000-8000-000000000011',
});
const VALID_HEADERS = {
  [GATEWAY_TOKEN_HEADER]: GW,
  'x-tenant-id': TENANT_ID,
  [ACTOR_HEADER]: ACTOR_B64,
  [ROLES_HEADER]: 'owner',
  'x-request-id': '01900000-0000-7000-8000-000000000020',
  'x-correlation-id': '01900000-0000-7000-8000-000000000030',
};

function makeFakeDb(payeeExists = true) {
  const row = payeeExists ? { id: '01J00000000000000000000001', psp_recipient_ref: 'fake_rcpt_1' } : undefined;
  const whereObj: Record<string, unknown> = {
    executeTakeFirst: async () => row,
    executeTakeFirstOrThrow: async () => row ?? (() => { throw new Error('not found'); })(),
    execute: async () => undefined,
  };
  whereObj.where = () => whereObj;
  whereObj.forUpdate = () => whereObj;

  return {
    transaction: () => ({
      execute: async (fn: (trx: unknown) => Promise<unknown>) => {
        const trx = {
          insertInto: () => ({
            ignore: () => ({ values: () => ({ execute: async () => undefined }) }),
            values: () => ({ execute: async () => undefined }),
          }),
          updateTable: () => ({
            set: () => whereObj,
          }),
          selectFrom: () => ({
            select: () => whereObj,
          }),
        };
        return fn(trx);
      },
    }),
    selectFrom: () => ({
      select: () => whereObj,
    }),
  };
}

describe('payees HTTP contract (T015)', () => {
  it('POST /v1/tenant/payees: 401 sem credencial de gateway', async () => {
    const app = Fastify();
    registerPayeeRoutes(app, {
      tenantDb: () => makeFakeDb() as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
    });
    const res = await app.inject({ method: 'POST', url: '/v1/tenant/payees', payload: {} });
    expect(res.statusCode).toBe(401);
  });

  it('POST /v1/tenant/payees: 403 quando x-actor-profile ausente', async () => {
    const app = Fastify();
    registerPayeeRoutes(app, {
      tenantDb: () => makeFakeDb() as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payees',
      headers: { [GATEWAY_TOKEN_HEADER]: GW, 'x-tenant-id': TENANT_ID, [ACTOR_HEADER]: ACTOR_B64 },
      payload: {},
    });
    expect(res.statusCode).toBe(403);
  });

  it('POST /v1/tenant/payees: 422 com payload inválido', async () => {
    const app = Fastify();
    registerPayeeRoutes(app, {
      tenantDb: () => makeFakeDb() as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payees',
      headers: VALID_HEADERS,
      payload: { level: 'business' },
    });
    expect(res.statusCode).toBe(422);
  });

  it('POST /v1/tenant/payees: 201 com payload válido', async () => {
    const app = Fastify();
    registerPayeeRoutes(app, {
      tenantDb: () => makeFakeDb() as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payees',
      headers: VALID_HEADERS,
      payload: {
        level: 'business',
        owner_ref: 'biz-1',
        holder_kind: 'pj',
        holder_name: 'Salão Teste LTDA',
        holder_document: '12345678000199',
        bank_account: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().state).toBe('under_review');
  });

  it('PUT /v1/tenant/payees/:payee_id/bank-account: 401, 403, 422 e 200', async () => {
    const app = Fastify();
    registerPayeeRoutes(app, {
      tenantDb: () => makeFakeDb() as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
    });

    const r401 = await app.inject({ method: 'PUT', url: '/v1/tenant/payees/p1/bank-account', payload: {} });
    expect(r401.statusCode).toBe(401);

    const r403 = await app.inject({
      method: 'PUT',
      url: '/v1/tenant/payees/p1/bank-account',
      headers: { [GATEWAY_TOKEN_HEADER]: GW, 'x-tenant-id': TENANT_ID, [ACTOR_HEADER]: ACTOR_B64 },
      payload: {},
    });
    expect(r403.statusCode).toBe(403);

    const r422 = await app.inject({
      method: 'PUT',
      url: '/v1/tenant/payees/p1/bank-account',
      headers: VALID_HEADERS,
      payload: { bank_account: { bank_code: '001' } },
    });
    expect(r422.statusCode).toBe(422);

    const r200 = await app.inject({
      method: 'PUT',
      url: '/v1/tenant/payees/p1/bank-account',
      headers: { ...VALID_HEADERS, 'x-reauthenticated': 'true' },
      payload: {
        bank_account: { bank_code: '341', branch: '0002', account: '99999', type: 'checking' },
      },
    });
    expect(r200.statusCode, r200.body).toBe(200);
    expect(r200.json().state).toBe('under_review');
  });
});

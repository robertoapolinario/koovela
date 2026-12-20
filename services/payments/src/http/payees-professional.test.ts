import { FakePaymentProvider } from '@koovela/platform-payments';
import {
  ACTOR_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
  TENANT_HEADER,
} from '@koovela/platform-tenancy';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { httpWorkforceSelfClient, type WorkforceSelfPort } from '../clients/workforce.ts';
import { registerPayeeRoutes } from './payees.ts';

const GW = 'gw-secret';
const TENANT_ID = '01900000-0000-7000-8000-000000000001';
const ACC_1 = '01900000-0000-7000-8000-00000000acc1';
const PRO_1 = '01900000-0000-7000-8000-0000000000b1';
const PRO_2 = '01900000-0000-7000-8000-0000000000b2';

function proHeaders(subjectId = ACC_1, roles = 'professional') {
  return {
    [GATEWAY_TOKEN_HEADER]: GW,
    [TENANT_HEADER]: TENANT_ID,
    [ACTOR_HEADER]: encodeActor({
      kind: 'staff',
      subject_id: subjectId,
      tenant_id: TENANT_ID,
      auth_time: Math.floor(Date.now() / 1000),
      session_id: '01900000-0000-7000-8000-000000000011',
    }),
    [ROLES_HEADER]: roles,
    'x-request-id': '01900000-0000-7000-8000-000000000020',
    'x-correlation-id': '01900000-0000-7000-8000-000000000030',
  };
}

interface PayeeSeedRow {
  id: string;
  level: string;
  owner_ref: string | null;
  owner_id: string | null;
  psp_recipient_ref: string;
  state: string;
  reject_reason: string | null;
  verified_at: string | null;
}

function makeDb(rows: readonly PayeeSeedRow[]) {
  const findById = (id: string) => rows.find((r) => r.id === id);
  const makeQuery = (filteredId?: string) => {
    const obj: Record<string, unknown> = {
      where: (col: string, _op: string, val: string) =>
        makeQuery(col === 'id' ? val : filteredId),
      forUpdate: () => obj,
      executeTakeFirst: async () => (filteredId ? findById(filteredId) : rows[0]),
      execute: async () => (filteredId ? rows.filter((r) => r.id === filteredId) : [...rows]),
    };
    return obj;
  };
  return {
    transaction: () => ({
      execute: async (fn: (trx: unknown) => Promise<unknown>) =>
        fn({
          insertInto: () => ({
            ignore: () => ({ values: () => ({ execute: async () => undefined }) }),
            values: () => ({ execute: async () => undefined }),
          }),
          updateTable: () => ({
            set: () => makeQuery(),
          }),
          selectFrom: () => ({
            select: () => makeQuery(),
          }),
        }),
    }),
    selectFrom: () => ({
      select: () => makeQuery(),
    }),
  };
}

function payeePayload(ownerRef: string, level: 'business' | 'professional' = 'professional') {
  return {
    level,
    owner_ref: ownerRef,
    holder_kind: 'pf' as const,
    holder_name: 'Camila Souza',
    holder_document: '12345678909',
    bank_account: { bank_code: '341', branch: '0001', account: '12345', type: 'checking' as const },
  };
}

const SEED_ROWS: readonly PayeeSeedRow[] = [
  {
    id: 'pay_pro_1',
    level: 'professional',
    owner_ref: null,
    owner_id: PRO_1,
    psp_recipient_ref: 'rcpt_1',
    state: 'active',
    reject_reason: null,
    verified_at: '2026-12-01T10:00:00.000Z',
  },
  {
    id: 'pay_pro_2',
    level: 'professional',
    owner_ref: null,
    owner_id: PRO_2,
    psp_recipient_ref: 'rcpt_2',
    state: 'active',
    reject_reason: null,
    verified_at: '2026-12-01T10:00:00.000Z',
  },
  {
    id: 'pay_biz_1',
    level: 'business',
    owner_ref: null,
    owner_id: 'biz-1',
    psp_recipient_ref: 'rcpt_biz',
    state: 'active',
    reject_reason: null,
    verified_at: '2026-12-01T10:00:00.000Z',
  },
];

describe('payees canonical professional_id ownership (PR #176 review)', () => {
  it('POST/PUT/GET permitem apenas pro_1 (resolvido via workforce) e negam acc_1 e pro_2', async () => {
    const workforce: WorkforceSelfPort = {
      getOwnProfessionalId: vi.fn(async () => PRO_1),
    };
    const app = Fastify();
    registerPayeeRoutes(app, {
      tenantDb: () => makeDb(SEED_ROWS) as never,
      provider: new FakePaymentProvider(),
      workforce,
      gatewayToken: () => GW,
    });

    const postOk = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payees',
      headers: proHeaders(ACC_1),
      payload: payeePayload(PRO_1),
    });
    expect(postOk.statusCode, postOk.body).toBe(201);

    const postAccId = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payees',
      headers: proHeaders(ACC_1),
      payload: payeePayload(ACC_1),
    });
    expect(postAccId.statusCode).toBe(403);

    const postOtherPro = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payees',
      headers: proHeaders(ACC_1),
      payload: payeePayload(PRO_2),
    });
    expect(postOtherPro.statusCode).toBe(403);

    const putOk = await app.inject({
      method: 'PUT',
      url: '/v1/tenant/payees/pay_pro_1/bank-account',
      headers: proHeaders(ACC_1),
      payload: { bank_account: { bank_code: '001', branch: '0002', account: '99999', type: 'checking' } },
    });
    expect(putOk.statusCode, putOk.body).toBe(200);

    const putOtherPro = await app.inject({
      method: 'PUT',
      url: '/v1/tenant/payees/pay_pro_2/bank-account',
      headers: proHeaders(ACC_1),
      payload: { bank_account: { bank_code: '001', branch: '0002', account: '99999', type: 'checking' } },
    });
    expect(putOtherPro.statusCode).toBe(403);

    const getRes = await app.inject({
      method: 'GET',
      url: '/v1/tenant/payees',
      headers: proHeaders(ACC_1),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().items.map((i: { id: string }) => i.id)).toEqual(['pay_pro_1']);
  });

  it('POST com level != professional falha 403 sem chamar workforce', async () => {
    const getOwn = vi.fn(async () => PRO_1);
    const app = Fastify();
    registerPayeeRoutes(app, {
      tenantDb: () => makeDb(SEED_ROWS) as never,
      provider: new FakePaymentProvider(),
      workforce: { getOwnProfessionalId: getOwn },
      gatewayToken: () => GW,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payees',
      headers: proHeaders(ACC_1),
      payload: payeePayload('biz-1', 'business'),
    });
    expect(res.statusCode).toBe(403);
    expect(getOwn).not.toHaveBeenCalled();
  });

  it('quando getOwnProfessionalId retorna null: POST/PUT dão 403 e GET retorna items vazio', async () => {
    const app = Fastify();
    registerPayeeRoutes(app, {
      tenantDb: () => makeDb(SEED_ROWS) as never,
      provider: new FakePaymentProvider(),
      workforce: { getOwnProfessionalId: async () => null },
      gatewayToken: () => GW,
    });

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/tenant/payees',
          headers: proHeaders(ACC_1),
          payload: payeePayload(PRO_1),
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/v1/tenant/payees/pay_pro_1/bank-account',
          headers: proHeaders(ACC_1),
          payload: { bank_account: { bank_code: '001', branch: '0002', account: '99999', type: 'checking' } },
        })
      ).statusCode,
    ).toBe(403);

    const getRes = await app.inject({
      method: 'GET',
      url: '/v1/tenant/payees',
      headers: proHeaders(ACC_1),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json()).toEqual({ items: [] });
  });

  it('propaga 503 quando workforce falha (fail-closed)', async () => {
    const app = Fastify();
    registerPayeeRoutes(app, {
      tenantDb: () => makeDb(SEED_ROWS) as never,
      provider: new FakePaymentProvider(),
      workforce: {
        getOwnProfessionalId: async () => {
          throw new AppError('platform.dependency_unavailable', 503);
        },
      },
      gatewayToken: () => GW,
    });

    const getRes = await app.inject({
      method: 'GET',
      url: '/v1/tenant/payees',
      headers: proHeaders(ACC_1),
    });
    expect(getRes.statusCode).toBe(503);

    const postRes = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payees',
      headers: proHeaders(ACC_1),
      payload: payeePayload(PRO_1),
    });
    expect(postRes.statusCode).toBe(503);
  });

  it('httpWorkforceSelfClient repassa apenas cabeçalhos permitidos e mapeia 200/404/500/rede', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const client = httpWorkforceSelfClient({ baseUrl: 'http://workforce.internal' });

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ professional_id: PRO_1 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const found = await client.getOwnProfessionalId({
      tenantId: TENANT_ID,
      headers: {
        [GATEWAY_TOKEN_HEADER]: GW,
        [ACTOR_HEADER]: 'actor-b64',
        [ROLES_HEADER]: 'professional',
        'x-unrelated-secret': 'do-not-forward',
      },
    });
    expect(found).toBe(PRO_1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual({
      [GATEWAY_TOKEN_HEADER]: GW,
      [ACTOR_HEADER]: 'actor-b64',
      [ROLES_HEADER]: 'professional',
      [TENANT_HEADER]: TENANT_ID,
    });

    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 404 }));
    expect(await client.getOwnProfessionalId({ tenantId: TENANT_ID, headers: {} })).toBeNull();

    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 403 }));
    expect(await client.getOwnProfessionalId({ tenantId: TENANT_ID, headers: {} })).toBeNull();

    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 500 }));
    await expect(client.getOwnProfessionalId({ tenantId: TENANT_ID, headers: {} })).rejects.toMatchObject({
      code: 'platform.dependency_unavailable',
      status: 503,
    });

    fetchMock.mockRejectedValueOnce(new Error('network down'));
    await expect(client.getOwnProfessionalId({ tenantId: TENANT_ID, headers: {} })).rejects.toMatchObject({
      code: 'platform.dependency_unavailable',
      status: 503,
    });

    vi.unstubAllGlobals();
  });
});

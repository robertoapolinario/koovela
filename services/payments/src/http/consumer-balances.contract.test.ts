import type { AppError } from '@koovela/platform-errors';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { ListConsumerBalancesResponse } from '@koovela/sdk/zod/payments';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerBalanceRoutes } from './balances.ts';

const GW = 'gw-secret';
const TENANT = '01900000-0000-7000-8000-000000000001';
const CONSUMER = '01900000-0000-7000-8000-000000000020';
const BRANCH_1 = '01900000-0000-7000-8000-0000000000b1';
const BRANCH_2 = '01900000-0000-7000-8000-0000000000b2';
const NETWORK = '01900000-0000-7000-8000-000000000050';
const IN_1 = '01900000-0000-7000-8000-000000000051';
const IN_2 = '01900000-0000-7000-8000-000000000052';

const item = (account_id: string, scope_branch_id: string | null) => ({
  account_id,
  balance: 5,
  reserved: 1,
  available: 4,
  used: 2,
  package_name: 'Corte 10x',
  package_version_id: '01900000-0000-7000-8000-000000000070',
  scope_branch_id,
  expires_at: null,
});

function build() {
  const asked: { tenantId: string; consumerId: string }[] = [];
  const app = Fastify();
  app.setErrorHandler((err, _req, reply) => {
    const e = err as AppError;
    void reply.status(e.status ?? 500).send({ code: e.code });
  });
  registerBalanceRoutes(app, {
    tenantDb: () => ({}) as never,
    gatewayToken: () => GW,
    serviceToken: () => undefined,
    ops: {
      apply: () => Promise.reject(new Error('fora deste teste')),
      async listMine(tenantId, consumerId) {
        asked.push({ tenantId, consumerId });
        return [item(NETWORK, null), item(IN_1, BRANCH_1), item(IN_2, BRANCH_2)];
      },
    },
  });
  const get = (roles: string, over: { branches?: string; session?: string; tenant?: string; consumer?: string; token?: string } = {}) =>
    app.inject({
      method: 'GET',
      url: `/v1/tenant/consumers/${over.consumer ?? CONSUMER}/balances`,
      headers: {
        [GATEWAY_TOKEN_HEADER]: over.token ?? GW,
        [TENANT_HEADER]: TENANT,
        [ROLES_HEADER]: roles,
        ...(over.branches !== undefined ? { [BRANCH_SCOPE_HEADER]: over.branches } : {}),
        [ACTOR_HEADER]: encodeActor({
          kind: roles === 'support' ? 'support' : 'staff',
          subject_id: BRANCH_1,
          session_id: BRANCH_1,
          auth_time: 0,
          tenant_id: over.tenant ?? TENANT,
          ...(over.session ? { support_session_id: over.session } : {}),
        } as never),
      },
    });
  return { get, asked };
}

const accounts = (r: { json: () => unknown }) => (r.json() as { items: { account_id: string }[] }).items.map((i) => i.account_id);

describe('pacotes de um cliente para a equipe (listConsumerBalances; REQ-PAG-062, REQ-SER-004)', () => {
  it('o Proprietário vê os pacotes do cliente pedido, no formato do contrato', async () => {
    const { get, asked } = build();
    const r = await get('owner');
    expect(r.statusCode).toBe(200);
    expect(ListConsumerBalancesResponse.safeParse(r.json()).success).toBe(true);
    expect((r.json() as { items: unknown[] }).items[0]).toEqual(item(NETWORK, null));
    expect(accounts(r)).toEqual([NETWORK, IN_1, IN_2]);
    expect(asked).toEqual([{ tenantId: TENANT, consumerId: CONSUMER }]);
  });

  it('Recepção e Gerente veem os pacotes da rede e os das próprias filiais', async () => {
    const { get } = build();
    expect(accounts(await get('receptionist', { branches: BRANCH_1 }))).toEqual([NETWORK, IN_1]);
    expect(accounts(await get('manager', { branches: BRANCH_2 }))).toEqual([NETWORK, IN_2]);
    expect(accounts(await get('receptionist', { branches: '' }))).toEqual([NETWORK]);
  });

  it('o suporte só entra com sessão de suporte; colaborador e consumidor não entram', async () => {
    const { get, asked } = build();
    expect((await get('support')).statusCode).toBe(403);
    expect((await get('professional')).statusCode).toBe(403);
    expect((await get('consumer')).statusCode).toBe(403);
    expect(asked).toHaveLength(0);
    expect((await get('support', { session: BRANCH_2 })).statusCode).toBe(200);
  });

  it('credencial inválida ou de outro tenant dá 401; id de cliente inválido é recusado', async () => {
    const { get, asked } = build();
    expect((await get('owner', { token: 'wrong' })).statusCode).toBe(401);
    expect((await get('owner', { tenant: BRANCH_2 })).statusCode).toBe(401);
    expect((await get('owner', { consumer: 'x' })).statusCode).toBeGreaterThanOrEqual(400);
    expect(asked).toHaveLength(0);
  });
});

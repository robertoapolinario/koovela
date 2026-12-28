import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { addMember, createStaff } from '../__tests__/staff-fixtures.ts';
import { identityPlugin } from '../plugin.ts';

/** Nome de quem escreveu um alerta de cuidado (spec 020, US3). */
const TOKEN = 't'.repeat(40);
let env: IdentityEnv;
let app: FastifyInstance;
beforeAll(async () => {
  env = await startIdentity();
  app = Fastify();
  await app.register(identityPlugin, { db: env.db, crypto: env.crypto, signingKeys: [env.key], revoked: env.revoked, serviceToken: TOKEN, webhookSecret: 'w'.repeat(20) });
});
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

const names = (payload: Record<string, unknown>, token = TOKEN) => app.inject({ method: 'POST', url: '/v1/internal/identity/staff/names', payload, headers: { authorization: `Bearer ${token}` } });

it('devolve o nome pela conta, inclusive de quem já saiu, e nunca de outro tenant', async () => {
  const [tenant, other] = [newId(), newId()];
  const [pro, gone, stranger] = await Promise.all([createStaff(env), createStaff(env), createStaff(env)]);
  await addMember(env, pro.person, tenant, 'professional');
  await addMember(env, gone.person, tenant, 'professional');
  await env.db.updateTable('identity_tenant_membership').set({ state: 'removed' }).where('person_id', '=', uuidToBin(gone.person)).execute();
  await addMember(env, stranger.person, other, 'owner');

  const res = await names({ tenant_id: tenant, account_ids: [pro.account, gone.account, stranger.account] });
  expect(res.statusCode, res.body).toBe(200);
  const items = res.json().items as { account_id: string; display_name: string }[];
  expect(items.map((i) => i.account_id).sort()).toEqual([pro.account, gone.account].sort());
  expect(items[0]).toEqual({ account_id: expect.any(String), display_name: 'Pessoa Sintética' });
});

it('só com a credencial de serviço e com pelo menos uma conta', async () => {
  expect((await names({ tenant_id: newId(), account_ids: [newId()] }, 'x'.repeat(40))).statusCode).toBe(401);
  expect((await names({ tenant_id: newId(), account_ids: [] })).statusCode).toBeGreaterThanOrEqual(400);
});

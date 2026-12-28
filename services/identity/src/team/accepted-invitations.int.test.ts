import { createHash, randomBytes } from 'node:crypto';
import fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { addMember, createStaff } from '../__tests__/staff-fixtures.ts';
import { identityPlugin } from '../plugin.ts';
import { acceptInvitation } from './invitations.ts';

let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const TOKEN = 'svc-token-identity-internal-test-0123456789';

it('devolve quem aceitou o convite de colaborador, com os convites reenviados e sem dado pessoal', async () => {
  const app = fastify();
  await app.register(identityPlugin, { db: env.db, crypto: env.crypto, signingKeys: [env.key], revoked: env.revoked, serviceToken: TOKEN, gatewayToken: 'gw-test-token', breached: async () => false, smsBudget: false });
  const call = (path: string, payload: Record<string, unknown>, token = TOKEN) => app.inject({ method: 'POST', url: `/v1/internal/identity/staff/${path}`, headers: { authorization: `Bearer ${token}` }, payload });
  const tenantId = newId();
  const owner = await createStaff(env, { email: 'dono-aceite@sintetico.test' });
  await addMember(env, owner.person, tenantId, 'owner');
  const invite = async (email: string) => ((await call('invite', { tenant_id: tenantId, email, role: 'professional', invited_by: owner.account })).json() as { invitation_id: string }).invitation_id;

  const first = await invite('bia@sintetico.test');
  const resent = await invite('bia@sintetico.test');
  await invite('sem-resposta@sintetico.test');
  expect((await call('accepted-invitations', { tenant_id: tenantId })).json()).toEqual({ items: [] });

  // O token só vai no e-mail; aqui o convite reenviado recebe um conhecido.
  await env.db.updateTable('identity_invitation').set({ token_hash: createHash('sha256').update('token-da-bia').digest() }).where('invitation_id', '=', uuidToBin(resent)).execute();
  await acceptInvitation({ db: env.db, crypto: env.crypto, breached: async () => false }, { token: 'token-da-bia', displayName: 'Bia Sintética', password: randomBytes(16).toString('hex') });

  expect((await call('accepted-invitations', { tenant_id: tenantId }, 'outra')).statusCode).toBe(401);
  const res = await call('accepted-invitations', { tenant_id: tenantId });
  expect(res.statusCode).toBe(200);
  const { items } = res.json() as { items: { person_id: string; invitations: { invitation_id: string; invited_by: string }[] }[] };
  expect(items).toHaveLength(1);
  expect(items[0]?.invitations.map((i) => i.invitation_id).sort()).toEqual([first, resent].sort());
  expect(items[0]?.invitations.every((i) => i.invited_by === owner.account)).toBe(true);
  expect(res.body).not.toMatch(/bia|sintetic/i);
  expect((await call('accepted-invitations', { tenant_id: newId() })).json()).toEqual({ items: [] });
  await app.close();
});

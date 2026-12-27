import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { addMember, createStaff } from '../__tests__/staff-fixtures.ts';
import { identityPlugin } from '../plugin.ts';

/** A mesma pessoa como consumidora e como equipe (spec 016, REQ-AVA-040): só com as duas contas comprovadas. */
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

const post = (path: string, payload: Record<string, unknown>) => app.inject({ method: 'POST', url: `/v1/internal/identity/consumers/${path}`, payload, headers: { authorization: `Bearer ${TOKEN}` } });
let phones = 0;
async function consumer(email: string, verified = true): Promise<string> {
  phones += 1;
  const id = (await post('pre-register', { name: 'Bia Lima', phone: `+551193333${String(phones).padStart(4, '0')}`, tenant_id: newId() })).json<{ consumer_id: string }>().consumer_id;
  await env.db
    .updateTable('identity_consumer')
    .set({ state: 'active', email: env.crypto.seal('identity_consumer.email', email), email_hmac: env.crypto.hash('email', email), email_verified_at: verified ? new Date() : null })
    .where('consumer_id', '=', uuidToBin(id))
    .execute();
  return id;
}
const isStaff = async (consumerId: string, tenantId: string): Promise<unknown> => (await post('contact', { consumer_id: consumerId, tenant_id: tenantId })).json().tenant_staff;

it.each(['owner', 'manager', 'receptionist', 'professional'] as const)('reconhece a mesma pessoa com o papel %s, só naquele tenant', async (role) => {
  const tenant = newId();
  const staff = await createStaff(env);
  await addMember(env, staff.person, tenant, role);
  const id = await consumer(staff.email);
  expect(await isStaff(id, tenant)).toBe(true);
  expect(await isStaff(id, newId())).toBe(false);
  expect(await isStaff(await consumer('outra@sintetico.test'), tenant)).toBe(false);
});

it('e-mail por confirmar, de um lado ou do outro, não liga as contas', async () => {
  const tenant = newId();
  const confirmed = await createStaff(env);
  await addMember(env, confirmed.person, tenant, 'owner');
  expect(await isStaff(await consumer(confirmed.email, false), tenant)).toBe(false);
  const pending = await createStaff(env, { verified: false });
  await addMember(env, pending.person, tenant, 'professional');
  expect(await isStaff(await consumer(pending.email), tenant)).toBe(false);
});

it('quem saiu da equipe volta a ser só consumidor; bloqueio temporário não tira ninguém da equipe', async () => {
  const tenant = newId();
  const staff = await createStaff(env);
  await addMember(env, staff.person, tenant, 'professional');
  const id = await consumer(staff.email);
  await env.db.updateTable('identity_staff_account').set({ state: 'temporarily_locked' }).where('account_id', '=', uuidToBin(staff.account)).execute();
  expect(await isStaff(id, tenant)).toBe(true);
  await env.db.updateTable('identity_tenant_membership').set({ state: 'removed' }).where('person_id', '=', uuidToBin(staff.person)).execute();
  expect(await isStaff(id, tenant)).toBe(false);
});

it('sem o tenant na consulta, nada sobre a equipe é informado', async () => {
  const id = await consumer('bia@sintetico.test');
  expect((await post('contact', { consumer_id: id })).json()).not.toHaveProperty('tenant_staff');
});

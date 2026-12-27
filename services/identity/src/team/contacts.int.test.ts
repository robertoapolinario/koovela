import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { addMember, createStaff } from '../__tests__/staff-fixtures.ts';
import { identityPlugin } from '../plugin.ts';

/** Quem recebe um aviso da filial (spec 016, REQ-AVA-021). */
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

const contacts = (payload: Record<string, unknown>, token = TOKEN) => app.inject({ method: 'POST', url: '/v1/internal/identity/staff/contacts', payload, headers: { authorization: `Bearer ${token}` } });
async function person(tenantId: string, role: Parameters<typeof addMember>[3], branches?: string[], verified = true) {
  const staff = await createStaff(env, { verified });
  await addMember(env, staff.person, tenantId, role, branches);
  return staff;
}
const set = (account: string, state: 'deactivated' | 'temporarily_locked') => env.db.updateTable('identity_staff_account').set({ state }).where('account_id', '=', uuidToBin(account)).execute();

it('Proprietários, Gerentes que alcançam a filial e só o colaborador do atendimento, uma vez cada', async () => {
  const [tenant, branch] = [newId(), newId()];
  const owner = await person(tenant, 'owner');
  await addMember(env, owner.person, tenant, 'professional');
  const manager = await person(tenant, 'manager', [branch]);
  const pro = await person(tenant, 'professional');
  // Ninguém destes recebe.
  await person(tenant, 'manager', [newId()]);
  await person(tenant, 'receptionist', [branch]);
  await person(tenant, 'professional');
  await person(newId(), 'owner');

  const res = await contacts({ tenant_id: tenant, branch_id: branch, person_id: pro.person });
  expect(res.statusCode).toBe(200);
  expect(res.json().items).toEqual([
    { person_id: owner.person, role: 'owner', name: 'Pessoa Sintética', email: owner.email },
    { person_id: manager.person, role: 'manager', name: 'Pessoa Sintética', email: manager.email },
    { person_id: pro.person, role: 'professional', name: 'Pessoa Sintética', email: pro.email },
  ]);
  // O Proprietário que também atendeu recebe um aviso só.
  expect((await contacts({ tenant_id: tenant, branch_id: branch, person_id: owner.person })).json().items.map((i: { person_id: string }) => i.person_id)).toEqual([owner.person, manager.person]);
  expect((await contacts({ tenant_id: tenant, branch_id: branch })).json().items).toHaveLength(2);
});

it('conta desativada, e-mail não confirmado ou papel removido ficam de fora; bloqueio temporário não', async () => {
  const [tenant, branch] = [newId(), newId()];
  const locked = await person(tenant, 'owner');
  await set(locked.account, 'temporarily_locked');
  const gone = await person(tenant, 'owner');
  await set(gone.account, 'deactivated');
  await person(tenant, 'owner', undefined, false);
  const removed = await person(tenant, 'owner');
  await env.db.updateTable('identity_tenant_membership').set({ state: 'removed' }).where('person_id', '=', uuidToBin(removed.person)).execute();
  expect((await contacts({ tenant_id: tenant, branch_id: branch })).json().items.map((i: { person_id: string }) => i.person_id)).toEqual([locked.person]);
});

it('só com a credencial de serviço', async () => {
  expect((await contacts({ tenant_id: newId(), branch_id: newId() }, 'x'.repeat(40))).statusCode).toBe(401);
  expect((await contacts({ tenant_id: 'x', branch_id: newId() })).statusCode).toBeGreaterThanOrEqual(400);
});

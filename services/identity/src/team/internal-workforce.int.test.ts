import fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { addMember, createStaff } from '../__tests__/staff-fixtures.ts';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { identityPlugin } from '../plugin.ts';

let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const TOKEN = 'svc-token-identity-internal-test-0123456789';

describe('rotas internas do identity para spec 007', () => {
  it('exige Bearer, resolve apenas display_name, convida e revoga papel professional', async () => {
    const app = fastify();
    const dropped: string[] = [];
    await app.register(identityPlugin, {
      db: env.db,
      crypto: env.crypto,
      signingKeys: [env.key],
      revoked: env.revoked,
      serviceToken: TOKEN,
      gatewayToken: 'gw-test-token',
      breached: async () => false,
      smsBudget: false,
      dropCache: async (k) => void dropped.push(...k),
    });

    const unauth = await app.inject({ method: 'POST', url: '/v1/internal/identity/people/resolve', payload: { person_ids: [newId()] } });
    expect(unauth.statusCode).toBe(401);

    const owner = await createStaff(env, { email: 'dono-int@sintetico.test' });
    const tenantId = newId();
    await addMember(env, owner.person, tenantId, 'owner');

    const pro = await createStaff(env, { email: 'pro-int@sintetico.test' });
    await addMember(env, pro.person, tenantId, 'professional');

    const resolved = await app.inject({
      method: 'POST',
      url: '/v1/internal/identity/people/resolve',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { person_ids: [pro.person, owner.person] },
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json()).toEqual({
      items: expect.arrayContaining([
        { person_id: pro.person, display_name: 'Pessoa Sintética' },
        { person_id: owner.person, display_name: 'Pessoa Sintética' },
      ]),
    });
    expect(JSON.stringify(resolved.json())).not.toContain('pro-int@sintetico.test');

    const invited = await app.inject({
      method: 'POST',
      url: '/v1/internal/identity/staff/invite',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { tenant_id: tenantId, email: 'novo-colab@sintetico.test', role: 'professional', invited_by: owner.account },
    });
    expect(invited.statusCode).toBe(201);
    expect(invited.json()).toMatchObject({ invitation_id: expect.any(String), expires_at: expect.any(String) });

    const revoked = await app.inject({
      method: 'POST',
      url: '/v1/internal/identity/staff/revoke-role',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { tenant_id: tenantId, person_id: pro.person, role: 'professional', actor_account_id: owner.account },
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toEqual({ revoked: true });
    expect(dropped.length).toBeGreaterThanOrEqual(1);

    const revokedAgain = await app.inject({
      method: 'POST',
      url: '/v1/internal/identity/staff/revoke-role',
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { tenant_id: tenantId, person_id: pro.person, role: 'professional' },
    });
    expect(revokedAgain.statusCode).toBe(200);
    expect(revokedAgain.json()).toEqual({ revoked: false });

    await app.close();
  });
});

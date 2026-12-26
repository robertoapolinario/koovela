import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { identityPlugin } from '../plugin.ts';

const TOKEN = 't'.repeat(40);
const TENANT = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e01';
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

const post = (path: string, payload: Record<string, unknown>, token = TOKEN) =>
  app.inject({ method: 'POST', url: `/v1/internal/identity/consumers/${path}`, payload, headers: { authorization: `Bearer ${token}` } });
const contact = (consumerId: string, token?: string) => post('contact', { consumer_id: consumerId }, token);
const register = async (phone: string) => (await post('pre-register', { name: 'Bia Lima', phone, tenant_id: TENANT })).json<{ consumer_id: string }>().consumer_id;
const update = (id: string, set: Record<string, unknown>) => env.db.updateTable('identity_consumer').set(set).where('consumer_id', '=', uuidToBin(id)).execute();

describe('contato do consumidor para os avisos (spec 011, REQ-NOT-003)', () => {
  it('só com a credencial de serviço', async () => {
    const id = await register('+5511932220001');
    expect((await contact(id, 'x'.repeat(40))).statusCode).toBe(401);
    expect((await contact('nao-e-uuid')).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('entrega o e-mail só depois de confirmado', async () => {
    const id = await register('+5511932220002');
    const email = env.crypto.seal('identity_consumer.email', 'bia@example.test');
    await update(id, { email, email_hmac: env.crypto.hash('email', 'bia@example.test') });
    expect((await contact(id)).json()).toEqual({ name: 'Bia Lima', phone: '+5511932220002', email: null, pre_registered: true });
    await update(id, { email_verified_at: new Date(), state: 'active' });
    expect((await contact(id)).json()).toEqual({ name: 'Bia Lima', phone: '+5511932220002', email: 'bia@example.test', pre_registered: false });
  });

  it('conta desativada ou em eliminação, e id desconhecido: 404', async () => {
    const id = await register('+5511932220003');
    for (const state of ['deactivated', 'erasure_pending']) {
      await update(id, { state });
      expect((await contact(id)).statusCode).toBe(404);
    }
    expect((await contact('0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0fff')).statusCode).toBe(404);
  });
});

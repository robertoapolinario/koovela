import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from './__tests__/identity-env.ts';
import { preRegisterConsumer } from './consumer/pre-register.ts';
import { identityPlugin } from './plugin.ts';

const SVC = 'svc-identity-care-otp';
let env: IdentityEnv;
let app: FastifyInstance;

beforeAll(async () => {
  env = await startIdentity();
  app = Fastify();
  await app.register(identityPlugin, {
    db: env.db,
    crypto: env.crypto,
    revoked: env.revoked,
    signingKeys: [env.key],
    serviceToken: SVC,
    limits: { store: { count: async () => ({ n: 0, last: undefined }), add: async () => undefined }, turnstile: async () => true },
    smsBudget: false,
  });
}, 180_000);

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

describe('OTP interno de consentimento no balcão (spec 020)', () => {
  it('emite desafio com propósito care_consent, nunca expõe celular/código na resposta, verifica código certo e recusa errado/outro consumidor', async () => {
    const tenantId = newId();
    const { consumer_id: consumerId } = await preRegisterConsumer({ db: env.db, crypto: env.crypto }, { name: 'Carla Dias', phone: '+5511998765432', tenantId });
    const { consumer_id: otherConsumerId } = await preRegisterConsumer({ db: env.db, crypto: env.crypto }, { name: 'Outro Cliente', phone: '+5511991112222', tenantId });

    const issueRes = await app.inject({
      method: 'POST',
      url: '/v1/internal/identity/care-consent/otp',
      headers: { authorization: `Bearer ${SVC}` },
      payload: { consumer_id: consumerId, ip: '203.0.113.5' },
    });
    expect(issueRes.statusCode).toBe(201);
    const issued = issueRes.json() as { challenge_id: string; phone_masked: string; expires_at: string };
    expect(issued.phone_masked).toContain('****-5432');
    expect(issueRes.body).not.toContain('+5511998765432');

    // Descobre o código apenas via envelope cifrado na fila do outbox (como o worker de envio faz).
    const outboxRes = await sql<{ payload: unknown }>`
      SELECT payload FROM koovela_identity.identity_outbox
      WHERE event_type = 'identity.otp.send_requested.v1'
    `.execute(env.root);
    const envelopes = outboxRes.rows.map(
      (r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { data: { challenge_id: string; code_ciphertext: string } },
    );
    const envelope = envelopes.find((e) => e.data.challenge_id === issued.challenge_id)!;
    const code = env.crypto.open('identity.otp.code', envelope.data.code_ciphertext);

    const chRow = await env.db.selectFrom('identity_otp_challenge').select('purpose').where('challenge_id', '=', uuidToBin(issued.challenge_id)).executeTakeFirstOrThrow();
    expect(chRow.purpose).toBe('care_consent');

    const wrongCode = await app.inject({
      method: 'POST',
      url: '/v1/internal/identity/care-consent/otp/verify',
      headers: { authorization: `Bearer ${SVC}` },
      payload: { challenge_id: issued.challenge_id, consumer_id: consumerId, code: code === '000000' ? '111111' : '000000' },
    });
    expect(wrongCode.statusCode).toBe(400);

    const wrongConsumer = await app.inject({
      method: 'POST',
      url: '/v1/internal/identity/care-consent/otp/verify',
      headers: { authorization: `Bearer ${SVC}` },
      payload: { challenge_id: issued.challenge_id, consumer_id: otherConsumerId, code },
    });
    expect(wrongConsumer.statusCode).toBe(400);

    const ok = await app.inject({
      method: 'POST',
      url: '/v1/internal/identity/care-consent/otp/verify',
      headers: { authorization: `Bearer ${SVC}` },
      payload: { challenge_id: issued.challenge_id, consumer_id: consumerId, code },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ verified: true });

    // Uso único: repetir o mesmo desafio falha.
    const reuse = await app.inject({
      method: 'POST',
      url: '/v1/internal/identity/care-consent/otp/verify',
      headers: { authorization: `Bearer ${SVC}` },
      payload: { challenge_id: issued.challenge_id, consumer_id: consumerId, code },
    });
    expect(reuse.statusCode).toBe(400);
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { fakeSms } from '@koovela/platform-sms';
import { verifyAccess } from '@koovela/platform-authz';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { identityPlugin } from '../plugin.ts';
import { otpSendConsumer } from '../otp/send-worker.ts';
import { jwksOf } from '../sessions/tokens.ts';
import type { Envelope } from '@koovela/platform-outbox';

/**
 * T029/T030 — etapa 1 ponta a ponta pelo plugin (quickstart §1): pedir código, o worker envia pelo SMS
 * fake, confirmar cria a conta e a sessão, sair e entrar de novo abre a mesma conta, refresh roda.
 */
let env: IdentityEnv;
const sms = fakeSms();
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const open = { count: async () => ({ n: 0, last: undefined }), add: async () => undefined };
async function app() {
  const a = Fastify({ trustProxy: true });
  await a.register(identityPlugin, { db: env.db, crypto: env.crypto, signingKeys: [env.key], revoked: env.revoked, limits: { store: open, turnstile: async () => true }, otpMinDurationMs: 0, webhookSecret: 'w'.repeat(20), serviceToken: 't'.repeat(40) });
  return a;
}

/** Faz o papel do relay da outbox + fila: entrega o pedido de envio ao consumidor do workers. */
async function deliverSms(challengeId: string) {
  const rows = await env.db.selectFrom('identity_outbox').select('payload').where('event_type', '=', 'identity.otp.send_requested.v1').execute();
  const envl = rows.map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as Envelope).find((e) => (e.data as { challenge_id: string }).challenge_id === challengeId) as Envelope;
  await otpSendConsumer({ crypto: async () => env.crypto, sms: () => sms }).handle(env.db, envl);
  return /(\d{6})/.exec(sms.last('+5511941112222')?.body ?? '')?.[1] as string;
}

async function signIn(a: Awaited<ReturnType<typeof app>>, name?: string) {
  const req = await a.inject({ method: 'POST', url: '/v1/auth/otp/request', payload: { phone: '11 94111-2222', ...(name ? { name } : {}) } });
  expect(req.statusCode).toBe(202);
  const { challenge_id } = req.json<{ challenge_id: string }>();
  const code = await deliverSms(challenge_id);
  const v = await a.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id, code, surface: 'consumer_app', device_name: 'iPhone' } });
  expect(v.statusCode).toBe(200);
  return v.json<{ consumer_id: string; access_token: string; refresh_token: string; profile_stage: number; session_id: string }>();
}

describe('etapa 1 do consumidor', () => {
  it('cadastra, sai e entra de novo na mesma conta; o SMS leva o código e nada vai para log', async () => {
    const a = await app();
    const first = await signIn(a, 'Dani');
    expect(first.profile_stage).toBe(1);
    expect(sms.last('+5511941112222')?.body).toMatch(/^Koovela: seu código é \d{6}\. Vale por 5 minutos/);
    const jwk = (await jwksOf([env.key])).keys[0]!;
    const claims = await verifyAccess(first.access_token, async () => jwk);
    expect(claims).toMatchObject({ sub: first.consumer_id, kind: 'consumer', sid: first.session_id });
    const again = await signIn(a);
    expect(again.consumer_id).toBe(first.consumer_id);
    expect(again.session_id).not.toBe(first.session_id);
    const row = await env.db.selectFrom('identity_consumer').select(['name', 'state', 'profile_stage']).where('phone_hmac', '=', env.crypto.hash('phone', '+5511941112222')).executeTakeFirstOrThrow();
    expect(env.crypto.open('identity_consumer.name', row.name)).toBe('Dani');
    expect(row.state).toBe('active');
    const ev = await env.db.selectFrom('identity_outbox').select('event_type').where('event_type', '=', 'identity.consumer.registered.v1').execute();
    expect(ev).toHaveLength(1);
  });

  it('refresh troca o par; reutilizar o antigo derruba a sessão', async () => {
    const a = await app();
    const s = await signIn(a);
    const r = await a.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refresh_token: s.refresh_token } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ session_id: s.session_id, kind: 'consumer' });
    const again = await a.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refresh_token: s.refresh_token } });
    expect(again.json()).toMatchObject({ code: 'identity.refresh_reused' });
    expect(env.revoked.keys.has(`sess:revoked:${s.session_id}`)).toBe(true);
  });

  it('webhook de falha soma no desafio; a 3ª mostra o contato do suporte', async () => {
    const a = await app();
    const { challenge_id } = (await a.inject({ method: 'POST', url: '/v1/auth/otp/request', payload: { phone: '+5511941113333' } })).json<{ challenge_id: string }>();
    for (let i = 0; i < 3; i++) {
      const w = await a.inject({ method: 'POST', url: '/v1/webhooks/sms/delivery', payload: { ref: challenge_id, status: 'failed' }, headers: { 'x-koovela-webhook-secret': 'w'.repeat(20) } });
      expect(w.statusCode).toBe(204);
    }
    expect((await a.inject({ url: `/v1/auth/otp/${challenge_id}/delivery` })).json()).toEqual({ delivery_failures: 3, show_support_contact: true });
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeEmail } from '@koovela/platform-email';
import type { Envelope } from '@koovela/platform-outbox';
import { createStaff, PASSWORD } from '../__tests__/staff-fixtures.ts';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { emailSendConsumer } from '../consumer/email-worker.ts';
import { memoryRateStore } from '../otp/rate-limit.ts';
import { confirmStaffSignup, requestStaffSignup, SIGNUP_TTL_MS } from './signup.ts';

// T095 — cadastro de conta de equipe pela própria pessoa (REQ-IDN-082; data-model.md `staff_signup.state`,
// `staff_signup.expires_at`): mesma resposta com e sem conta, senha forte, limites do OTP, confirmação de uso único.
let env: IdentityEnv;
const mail = fakeEmail();
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const ok = async () => false;
const deps = (now = new Date(), store = memoryRateStore(), turnstile = async () => true) => ({ db: env.db, crypto: env.crypto, limits: { store, turnstile }, breached: ok, minDurationMs: 150, now: () => now });
const ip = () => `198.51.100.${Math.floor(Math.random() * 250) + 1}`;
const email = () => `pessoa-${Math.random().toString(36).slice(2)}@sintetico.test`;

async function drain(): Promise<void> {
  const rows = await env.db.selectFrom('identity_outbox').select(['payload', 'event_id']).where('event_type', '=', 'identity.email.notice_requested.v1').where('published_at', 'is', null).execute();
  const worker = emailSendConsumer({ crypto: async () => env.crypto, email: () => mail, links: () => ({ consumer: 'http://app.koovela.localhost', staff: 'http://painel.koovela.localhost' }) });
  for (const r of rows) {
    await worker.handle(env.db, (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as Envelope);
    await env.db.updateTable('identity_outbox').set({ published_at: new Date() }).where('event_id', '=', r.event_id).execute();
  }
}
const tokenIn = (to: string) => decodeURIComponent(/token=([^\s]+)/.exec(mail.last(to)?.text ?? '')?.[1] ?? '');

describe('cadastro de conta de equipe', () => {
  it('mesma resposta e tempo mínimo com e sem conta; quem tem conta recebe o aviso para entrar', async () => {
    const existing = await createStaff(env);
    const fresh = email();
    const t0 = performance.now();
    await expect(requestStaffSignup(deps(), { email: existing.email, displayName: 'Pessoa', password: PASSWORD, ip: ip() })).resolves.toBeUndefined();
    const a = performance.now() - t0;
    const t1 = performance.now();
    await expect(requestStaffSignup(deps(), { email: fresh, displayName: 'Pessoa Nova', password: PASSWORD, ip: ip() })).resolves.toBeUndefined();
    const b = performance.now() - t1;
    expect(Math.min(a, b)).toBeGreaterThanOrEqual(140);
    await drain();
    expect(mail.last(existing.email)?.text).toMatch(/já tem conta/);
    expect(mail.last(existing.email)?.text).not.toMatch(/token=/);
    expect(mail.last(fresh)?.text).toMatch(/confirmar-conta\?token=/);
  });

  it('senha fraca ou vazada é recusada; limites e anti-robô do OTP valem com o e-mail', async () => {
    await expect(requestStaffSignup(deps(), { email: email(), displayName: 'P', password: 'curta', ip: ip() })).rejects.toMatchObject({ code: 'identity.password_weak' });
    const store = memoryRateStore();
    const addr = ip();
    const e = email();
    await requestStaffSignup(deps(new Date(), store), { email: e, displayName: 'P', password: PASSWORD, ip: addr });
    // Segundo pedido da mesma origem na hora: exige o desafio anti-robô.
    await expect(requestStaffSignup(deps(new Date(), store, async () => false), { email: email(), displayName: 'P', password: PASSWORD, ip: addr })).rejects.toMatchObject({ code: 'identity.turnstile_required' });
    // Mesmo e-mail em menos de 60 s: limitado.
    await expect(requestStaffSignup(deps(new Date(), store), { email: e, displayName: 'P', password: PASSWORD, ip: ip(), turnstileToken: 'ok' })).rejects.toMatchObject({ code: 'identity.otp_rate_limited' });
  });

  it('confirmação cria a conta, publica signed_up e devolve o desafio do segundo fator; link é de uso único', async () => {
    const e = email();
    await requestStaffSignup(deps(), { email: e, displayName: 'Marina Costa', password: PASSWORD, ip: ip() });
    await drain();
    const token = tokenIn(e);
    const r = await confirmStaffSignup({ db: env.db, crypto: env.crypto }, { token });
    expect(r.mfa_challenge_id).toMatch(/^[0-9a-f-]{36}$/);
    const acc = await env.db.selectFrom('identity_staff_account').select(['state', 'kind', 'email_verified_at', 'mfa_enrolled_at']).where('email_hmac', '=', env.crypto.hash('email', e)).executeTakeFirstOrThrow();
    expect(acc).toMatchObject({ state: 'active', kind: 'tenant_staff', mfa_enrolled_at: null });
    expect(acc.email_verified_at).not.toBeNull();
    const events = (await env.db.selectFrom('identity_outbox').select('event_type').execute()).map((x) => x.event_type);
    expect(events).toContain('identity.staff.signed_up.v1');
    await expect(confirmStaffSignup({ db: env.db, crypto: env.crypto }, { token })).rejects.toMatchObject({ code: 'identity.signup_invalid' });
  });

  it('link vencido ou substituído por pedido novo é recusado', async () => {
    const e = email();
    const now = new Date();
    await requestStaffSignup(deps(now), { email: e, displayName: 'P', password: PASSWORD, ip: ip() });
    await drain();
    const first = tokenIn(e);
    await requestStaffSignup(deps(new Date(now.getTime() + 120_000)), { email: e, displayName: 'P', password: PASSWORD, ip: ip() });
    await drain();
    const second = tokenIn(e);
    expect(second).not.toBe(first);
    await expect(confirmStaffSignup({ db: env.db, crypto: env.crypto }, { token: first })).rejects.toMatchObject({ code: 'identity.signup_invalid' });
    const late = new Date(now.getTime() + SIGNUP_TTL_MS + 180_000);
    await expect(confirmStaffSignup({ db: env.db, crypto: env.crypto, now: () => late }, { token: second })).rejects.toMatchObject({ code: 'identity.signup_invalid' });
  });
});

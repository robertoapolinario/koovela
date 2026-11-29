import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from './identity-env.ts';
import { createStaff, PASSWORD, staffDeps } from './staff-fixtures.ts';
import { verifyOtpAndSignIn } from '../consumer/stage1.ts';
import { issueChallenge } from '../otp/challenge.ts';
import { memoryRateStore } from '../otp/rate-limit.ts';
import { requestOtp } from '../otp/request.ts';
import { refreshSession } from '../sessions/refresh.ts';
import { login } from '../staff/auth.ts';
import { newTotpSecret } from '../staff/totp.ts';

// T083 — reutilização de token, enumeração e celular reciclado não tomam nenhuma conta (SC-009).
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

async function consumer(phone: string) {
  const c = await issueChallenge({ db: env.db, crypto: env.crypto }, { phone, purpose: 'login', ipTrunc: '203.0.113.0', pendingName: 'Ana' });
  return verifyOtpAndSignIn({ db: env.db, crypto: env.crypto, key: env.key }, { challengeId: c.challengeId, code: c.code, surface: 'consumer_app' });
}

describe('tomada de conta', () => {
  it('refresh reutilizado derruba a sessão inteira, inclusive o token novo do atacante ou da vítima', async () => {
    const s = await consumer('+5511991110001');
    const deps = { db: env.db, key: env.key, revoked: env.revoked };
    const rotated = await refreshSession(deps, s.refresh_token);
    await expect(refreshSession(deps, s.refresh_token)).rejects.toMatchObject({ code: 'identity.refresh_reused' });
    await expect(refreshSession(deps, rotated.refresh_token)).rejects.toMatchObject({ status: 401 });
    const row = await env.db.selectFrom('identity_session').select('revoked_reason').where('subject_id', '=', uuidToBin(s.consumer_id)).executeTakeFirstOrThrow();
    expect(row.revoked_reason).toBe('reuse_detected');
  });

  it('código OTP usado não abre segunda sessão', async () => {
    const c = await issueChallenge({ db: env.db, crypto: env.crypto }, { phone: '+5511991110002', purpose: 'login', ipTrunc: '203.0.113.0', pendingName: 'Ana' });
    const deps = { db: env.db, crypto: env.crypto, key: env.key };
    await verifyOtpAndSignIn(deps, { challengeId: c.challengeId, code: c.code, surface: 'consumer_app' });
    await expect(verifyOtpAndSignIn(deps, { challengeId: c.challengeId, code: c.code, surface: 'consumer_web' })).rejects.toMatchObject({ code: 'identity.otp_invalid' });
  });

  it('pedir OTP não revela se o celular tem conta', async () => {
    await consumer('+5511991110003');
    const deps = { db: env.db, crypto: env.crypto, limits: { store: memoryRateStore(), turnstile: async () => true } };
    const known = await requestOtp(deps, { phone: '+5511991110003', ip: '203.0.113.9', turnstileToken: 'ok' });
    const unknown = await requestOtp(deps, { phone: '+5511991110004', ip: '203.0.113.9', turnstileToken: 'ok' });
    expect(Object.keys(known).sort()).toEqual(Object.keys(unknown).sort());
    expect(known.resend_after_seconds).toBe(unknown.resend_after_seconds);
  });

  it('entrada da equipe: e-mail inexistente e senha errada dão o mesmo erro', async () => {
    const s = await createStaff(env, { totpSecret: newTotpSecret() });
    const wrongPass = login(staffDeps(env), { email: s.email, password: 'outra-senha-qualquer-longa', surface: 'tenant_web' });
    const noUser = login(staffDeps(env), { email: 'ninguem@sintetico.test', password: PASSWORD, surface: 'tenant_web' });
    await expect(wrongPass).rejects.toMatchObject({ code: 'identity.login_failed', status: 401 });
    await expect(noUser).rejects.toMatchObject({ code: 'identity.login_failed', status: 401 });
  });

  it('celular reciclado: o novo dono do número não entra na conta antiga sem a data de nascimento', async () => {
    const s = await consumer('+5511991110005');
    await env.db.updateTable('identity_consumer').set({ profile_stage: 2, birth_date: env.crypto.seal('identity_consumer.birth_date', '1990-05-01'), last_seen_at: new Date(Date.now() - 200 * 24 * 3_600_000) }).where('consumer_id', '=', uuidToBin(s.consumer_id)).execute();
    const c = await issueChallenge({ db: env.db, crypto: env.crypto }, { phone: '+5511991110005', purpose: 'login', ipTrunc: '203.0.113.0' });
    const deps = { db: env.db, crypto: env.crypto, key: env.key };
    await expect(verifyOtpAndSignIn(deps, { challengeId: c.challengeId, code: c.code, surface: 'consumer_app' })).rejects.toMatchObject({ code: 'identity.birth_date_required' });
    await expect(verifyOtpAndSignIn(deps, { challengeId: c.challengeId, code: c.code, surface: 'consumer_app', birthDate: '1985-01-01' })).rejects.toMatchObject({ code: 'identity.birth_date_mismatch' });
  });
});

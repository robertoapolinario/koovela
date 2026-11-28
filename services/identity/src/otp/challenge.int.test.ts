import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { issueChallenge, OTP_MAX_ATTEMPTS, OTP_TTL_MS, verifyChallenge } from './challenge.ts';

// T023 — 6 dígitos, 5 min, até 5 tentativas, uso único (data-model.md `otp_challenge.*`; REQ-IDN-010).
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const deps = () => ({ db: env.db, crypto: env.crypto });
const issue = (phone = '+5511900000001', now = new Date()) => issueChallenge(deps(), { phone, purpose: 'login', ipTrunc: '203.0.113.0', now });
const row = (id: string) => env.db.selectFrom('identity_otp_challenge').selectAll().where('challenge_id', '=', uuidToBin(id)).executeTakeFirstOrThrow();

describe('desafio OTP', () => {
  it('6 dígitos de gerador criptográfico, guardado só como HMAC, sem o celular em claro', async () => {
    const c = await issue();
    expect(c.code).toMatch(/^\d{6}$/);
    const r = await row(c.challengeId);
    expect(r.code_hmac).toHaveLength(32);
    expect(r.code_hmac.toString('hex')).not.toContain(Buffer.from(c.code).toString('hex'));
    expect(r.phone_hmac).toEqual(env.crypto.hash('phone', '+5511900000001'));
    expect(JSON.stringify(r)).not.toContain('900000001');
    expect(r.expires_at.getTime() - r.created_at.getTime()).toBeGreaterThanOrEqual(OTP_TTL_MS - 1000);
    expect(OTP_TTL_MS).toBe(5 * 60_000);
    const codes = new Set(await Promise.all(Array.from({ length: 30 }, async () => (await issue(`+551190000${String(Math.floor(Math.random() * 9000) + 1000)}`)).code)));
    expect(codes.size).toBeGreaterThan(25);
  });

  it('código certo: verifica uma vez só (uso único)', async () => {
    const c = await issue();
    const ok = await verifyChallenge(deps(), { challengeId: c.challengeId, code: c.code, purpose: 'login' });
    expect(ok.phoneHmac).toEqual(env.crypto.hash('phone', '+5511900000001'));
    expect((await row(c.challengeId)).state).toBe('verified');
    await expect(verifyChallenge(deps(), { challengeId: c.challengeId, code: c.code, purpose: 'login' })).rejects.toMatchObject({ code: 'identity.otp_invalid' });
  });

  it('5 tentativas erradas esgotam o desafio, mesmo que a 6ª esteja certa', async () => {
    const c = await issue();
    const wrong = c.code === '000000' ? '111111' : '000000';
    for (let i = 0; i < OTP_MAX_ATTEMPTS; i++) await expect(verifyChallenge(deps(), { challengeId: c.challengeId, code: wrong, purpose: 'login' })).rejects.toMatchObject({ code: 'identity.otp_invalid' });
    expect((await row(c.challengeId)).state).toBe('exhausted');
    await expect(verifyChallenge(deps(), { challengeId: c.challengeId, code: c.code, purpose: 'login' })).rejects.toMatchObject({ code: 'identity.otp_invalid' });
  });

  it('expira em 5 minutos; outra finalidade ou desafio desconhecido são recusados com o mesmo erro', async () => {
    const past = new Date(Date.now() - OTP_TTL_MS - 1000);
    const old = await issue('+5511900000001', past);
    await expect(verifyChallenge(deps(), { challengeId: old.challengeId, code: old.code, purpose: 'login' })).rejects.toMatchObject({ code: 'identity.otp_invalid' });
    expect((await row(old.challengeId)).state).toBe('expired');
    const c = await issue();
    await expect(verifyChallenge(deps(), { challengeId: c.challengeId, code: c.code, purpose: 'account_deletion' })).rejects.toMatchObject({ code: 'identity.otp_invalid' });
    await expect(verifyChallenge(deps(), { challengeId: '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f', code: '123456', purpose: 'login' })).rejects.toMatchObject({ code: 'identity.otp_invalid' });
  });

  it('o envio vai pela fila identity.otp.send, com celular e código cifrados', async () => {
    const c = await issue('+5511900000077');
    const out = await env.db.selectFrom('identity_outbox').select(['event_type', 'exchange', 'payload']).where('event_type', '=', 'identity.otp.send_requested.v1').execute();
    const mine = out.map((o) => (typeof o.payload === 'string' ? JSON.parse(o.payload) : o.payload) as { data: Record<string, string> }).find((p) => p.data.challenge_id === c.challengeId);
    expect(out[0]?.exchange).toBe('identity.otp');
    expect(mine?.data).toEqual({ challenge_id: c.challengeId, phone_ciphertext: expect.stringMatching(/^kv\d+\./), code_ciphertext: expect.stringMatching(/^kv\d+\./) });
    expect(JSON.stringify(out)).not.toContain('900000077');
    expect(JSON.stringify(out)).not.toContain(c.code);
  });
});

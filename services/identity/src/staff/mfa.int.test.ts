import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyAccess } from '@koovela/platform-authz';
import { uuidToBin } from '@koovela/platform-tenancy';
import { addMember, createStaff, PASSWORD, staffDeps, totpAt } from '../__tests__/staff-fixtures.ts';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { jwksOf } from '../sessions/tokens.ts';
import { confirmTotpEnrollment, login, mfa, startTotpEnrollment, switchTenant } from './auth.ts';
import { newTotpSecret } from './totp.ts';

// T048 — segundo fator obrigatório, TOTP ±1, 10 códigos de recuperação de uso único (REQ-IDN-021/027, SC-006).
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());
const T = '0190f0a1-0000-7000-8000-00000000000a';
const T2 = '0190f0a1-0000-7000-8000-00000000000b';
const claims = async (token: string, at = new Date('2026-11-28T12:00:00Z')) => {
  const jwk = (await jwksOf([env.key])).keys[0]!;
  return verifyAccess(token, async () => jwk, at);
};

describe('segundo fator', () => {
  it('sem fator cadastrado não há sessão: o login só devolve o desafio de cadastro', async () => {
    const s = await createStaff(env);
    const r = await login(staffDeps(env), { email: s.email, password: PASSWORD, surface: 'tenant_web' });
    expect(r).toMatchObject({ enrollment_required: true, methods: [] });
    await expect(mfa(staffDeps(env), { challengeId: r.mfa_challenge_id, method: 'totp', code: '000000' })).rejects.toMatchObject({ code: 'identity.mfa_invalid' });
    expect(await env.db.selectFrom('identity_session').select('session_id').where('subject_id', '=', uuidToBin(s.account)).execute()).toHaveLength(0);
  });

  it('cadastro do TOTP entrega 10 códigos de recuperação e a sessão com o tenant único', async () => {
    const s = await createStaff(env);
    await addMember(env, s.person, T, 'owner');
    const now = new Date('2026-11-28T12:00:00Z');
    const deps = staffDeps(env, () => now);
    const r = await login(deps, { email: s.email, password: PASSWORD, surface: 'tenant_web' });
    const { secret, otpauth_uri } = await startTotpEnrollment(deps, r.mfa_challenge_id);
    expect(otpauth_uri).toMatch(/^otpauth:\/\/totp\/Koovela:/);
    const done = await confirmTotpEnrollment(deps, r.mfa_challenge_id, await totpAt(secret, now));
    expect(done.recovery_codes).toHaveLength(10);
    expect(new Set(done.recovery_codes).size).toBe(10);
    expect(done.tenants).toEqual([{ tenant_id: T, roles: ['owner'] }]);
    expect(await claims(done.access_token)).toMatchObject({ kind: 'staff', sub: s.account, tid: T });
  });

  it('TOTP aceita ±1 passo, recusa ±2 e o mesmo código duas vezes', async () => {
    const secret = newTotpSecret();
    const s = await createStaff(env, { totpSecret: secret });
    const now = new Date('2026-11-28T12:00:00Z');
    const deps = staffDeps(env, () => now);
    const go = async (code: string) => mfa(deps, { challengeId: (await login(deps, { email: s.email, password: PASSWORD, surface: 'tenant_web' })).mfa_challenge_id, method: 'totp', code });
    await expect(go(await totpAt(secret, new Date(now.getTime() - 60_000)))).rejects.toMatchObject({ code: 'identity.mfa_invalid' });
    const prev = await totpAt(secret, new Date(now.getTime() - 30_000));
    await expect(go(prev)).resolves.toBeTruthy();
    await expect(go(prev)).rejects.toMatchObject({ code: 'identity.mfa_invalid' }); // mesmo passo
    await expect(go(await totpAt(secret, new Date(now.getTime() + 30_000)))).resolves.toBeTruthy();
  });

  it('código de recuperação vale uma vez; o desafio aguenta 5 erros', async () => {
    const s = await createStaff(env);
    const now = new Date('2026-11-28T12:00:00Z');
    const deps = staffDeps(env, () => now);
    const r = await login(deps, { email: s.email, password: PASSWORD, surface: 'pro_app' });
    const { secret } = await startTotpEnrollment(deps, r.mfa_challenge_id);
    const { recovery_codes } = await confirmTotpEnrollment(deps, r.mfa_challenge_id, await totpAt(secret, now));
    const code = (recovery_codes as string[])[0] as string;
    const c1 = await login(deps, { email: s.email, password: PASSWORD, surface: 'pro_app' });
    expect(c1.methods).toEqual(['totp', 'recovery_code']);
    await expect(mfa(deps, { challengeId: c1.mfa_challenge_id, method: 'recovery_code', code: code.toUpperCase() })).resolves.toBeTruthy();
    const c2 = await login(deps, { email: s.email, password: PASSWORD, surface: 'pro_app' });
    await expect(mfa(deps, { challengeId: c2.mfa_challenge_id, method: 'recovery_code', code })).rejects.toMatchObject({ code: 'identity.mfa_invalid' });
    for (let i = 0; i < 4; i++) await expect(mfa(deps, { challengeId: c2.mfa_challenge_id, method: 'totp', code: '000000' })).rejects.toBeTruthy();
    // 5 tentativas erradas: nem o código certo vale mais neste desafio.
    await expect(mfa(deps, { challengeId: c2.mfa_challenge_id, method: 'totp', code: await totpAt(secret, now) })).rejects.toMatchObject({ code: 'identity.mfa_invalid' });
  });

  it('switch-tenant emite nova credencial só para tenant com vínculo, e derruba a anterior', async () => {
    const secret = newTotpSecret();
    const s = await createStaff(env, { totpSecret: secret });
    await addMember(env, s.person, T, 'owner');
    await addMember(env, s.person, T2, 'receptionist', ['b1']);
    const now = new Date('2026-11-28T12:00:00Z');
    const deps = staffDeps(env, () => now);
    const first = await mfa(deps, { challengeId: (await login(deps, { email: s.email, password: PASSWORD, surface: 'tenant_web' })).mfa_challenge_id, method: 'totp', code: await totpAt(secret, now) });
    expect(first.active_tenant_id).toBeNull(); // dois tenants: a pessoa escolhe
    expect(first.tenants).toHaveLength(2);
    const sw = await switchTenant(deps, { sessionId: first.session_id, accountId: s.account, tenantId: T2 });
    expect(await claims(sw.access_token)).toMatchObject({ tid: T2 });
    expect(env.revoked.keys.has(`sess:revoked:${first.session_id}`)).toBe(true);
    await expect(switchTenant(deps, { sessionId: sw.session_id, accountId: s.account, tenantId: '0190f0a1-0000-7000-8000-0000000000ff' })).rejects.toMatchObject({ status: 404 });
  });
});

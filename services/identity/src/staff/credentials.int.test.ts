import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidToBin } from '@koovela/platform-tenancy';
import { createStaff, PASSWORD, staffDeps } from '../__tests__/staff-fixtures.ts';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { login } from './auth.ts';
import { MAX_FAILURES } from './lockout.ts';
import { assertStrongPassword, hashSecret, hibpCheck } from './password.ts';

// T047 — senha forte (12+, vazada recusada pelo HIBP ou lista local), argon2id e bloqueio (REQ-IDN-020/026).
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

describe('credenciais da equipe', () => {
  it('menos de 12 caracteres ou vazada é recusada; HIBP por range (só 5 caracteres saem); lista local se a API falhar', async () => {
    const seen: string[] = [];
    const hibp = hibpCheck({ enabled: true, fetch: (async (url: string) => {
      seen.push(String(url));
      // Resposta do range com o sufixo de "senhaforte123!" marcado como vazado.
      return new Response('0000000000000000000000000000000000A:0\nF1D2A0D6E4D6C1B1A1F4E0D8B7C6A5B4C3D:3\n', { status: 200 });
    }) as typeof fetch });
    await expect(assertStrongPassword('curta123', hibp)).rejects.toMatchObject({ code: 'identity.password_weak' });
    await expect(assertStrongPassword('uma senha boa e longa', hibp)).resolves.toBeUndefined();
    expect(seen.every((u) => /\/range\/[0-9A-F]{5}$/.test(u))).toBe(true);
    const down = hibpCheck({ enabled: true, fetch: (async () => { throw new Error('fora'); }) as typeof fetch });
    await expect(assertStrongPassword('password1234', down)).rejects.toMatchObject({ code: 'identity.password_breached' });
    await expect(assertStrongPassword('uma senha boa e longa', down)).resolves.toBeUndefined();
  });

  it('argon2id com os parâmetros OWASP', async () => {
    expect(await hashSecret(PASSWORD)).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  });

  it('10 falhas seguidas → bloqueio de 15 min e e-mail; e-mail desconhecido e senha errada dão o mesmo erro', async () => {
    const s = await createStaff(env);
    let now = new Date('2026-11-28T12:00:00Z');
    const deps = staffDeps(env, () => now);
    await expect(login(deps, { email: 'ninguem@sintetico.test', password: PASSWORD, surface: 'tenant_web' })).rejects.toMatchObject({ code: 'identity.login_failed', status: 401 });
    for (let i = 0; i < MAX_FAILURES; i++) await expect(login(deps, { email: s.email, password: 'senha-errada-0000', surface: 'tenant_web' })).rejects.toMatchObject({ code: 'identity.login_failed' });
    await expect(login(deps, { email: s.email, password: PASSWORD, surface: 'tenant_web' })).rejects.toMatchObject({ code: 'identity.account_locked', status: 423 });
    const row = await env.db.selectFrom('identity_staff_account').select(['locked_until', 'state']).where('account_id', '=', uuidToBin(s.account)).executeTakeFirstOrThrow();
    expect(row.locked_until?.getTime()).toBe(now.getTime() + 15 * 60_000);
    const notice = await env.db.selectFrom('identity_outbox').select('event_type').where('event_type', '=', 'identity.email.notice_requested.v1').execute();
    expect(notice.length).toBeGreaterThanOrEqual(1);
    now = new Date(now.getTime() + 15 * 60_000 + 1);
    await expect(login(deps, { email: s.email, password: PASSWORD, surface: 'tenant_web' })).resolves.toMatchObject({ enrollment_required: true });
  });

  it('e-mail não confirmado não entra; Gestão só no back-office e equipe nunca nele', async () => {
    const unverified = await createStaff(env, { verified: false });
    await expect(login(staffDeps(env), { email: unverified.email, password: PASSWORD, surface: 'tenant_web' })).rejects.toMatchObject({ code: 'identity.login_failed' });
    const admin = await createStaff(env, { kind: 'platform_admin' });
    await expect(login(staffDeps(env), { email: admin.email, password: PASSWORD, surface: 'tenant_web' })).rejects.toMatchObject({ code: 'identity.login_failed' });
    await expect(login(staffDeps(env), { email: admin.email, password: PASSWORD, surface: 'admin_web' })).resolves.toBeTruthy();
  });
});

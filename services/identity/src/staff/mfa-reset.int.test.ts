import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidToBin } from '@koovela/platform-tenancy';
import { createStaff, PASSWORD, staffDeps } from '../__tests__/staff-fixtures.ts';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { issueSession } from '../sessions/issue.ts';
import { login } from './auth.ts';
import { resetSecondFactor } from './mfa-reset.ts';
import { newTotpSecret } from './totp.ts';

// T087 — recuperação do segundo fator sem os códigos, pelo suporte (REQ-IDN-027).
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

async function admin(profile: 'support' | 'growth') {
  const a = await createStaff(env, { kind: 'platform_admin', totpSecret: newTotpSecret() });
  await env.db.insertInto('identity_platform_admin_profile').values({ account_id: uuidToBin(a.account), profile, support_level: profile === 'support' ? 'n2' : null, created_by: uuidToBin(a.account), state: 'active' }).execute();
  return a.account;
}

describe('recuperação do segundo fator pelo suporte', () => {
  it('apaga o fator, derruba as sessões e a próxima entrada pede o cadastro de novo', async () => {
    const support = await admin('support');
    const s = await createStaff(env, { totpSecret: newTotpSecret() });
    const sess = await issueSession(env.db, env.key, { subjectKind: 'staff', subjectId: s.account, surface: 'tenant_web' });
    expect(await login(staffDeps(env), { email: s.email, password: PASSWORD, surface: 'tenant_web' })).toMatchObject({ enrollment_required: false });
    await resetSecondFactor({ db: env.db, revoked: env.revoked }, { accountId: s.account, actorAccountId: support });
    expect(env.revoked.keys.has(`sess:revoked:${sess.session_id}`)).toBe(true);
    expect(await login(staffDeps(env), { email: s.email, password: PASSWORD, surface: 'tenant_web' })).toMatchObject({ enrollment_required: true, methods: [] });
    const codes = await env.db.selectFrom('identity_recovery_code').select('code_id').where('account_id', '=', uuidToBin(s.account)).execute();
    expect(codes).toHaveLength(0);
  });

  it('só suporte ou SRE, e nunca a própria conta', async () => {
    const growth = await admin('growth');
    const support = await admin('support');
    const s = await createStaff(env, { totpSecret: newTotpSecret() });
    await expect(resetSecondFactor({ db: env.db, revoked: env.revoked }, { accountId: s.account, actorAccountId: growth })).rejects.toMatchObject({ code: 'authz.forbidden' });
    await expect(resetSecondFactor({ db: env.db, revoked: env.revoked }, { accountId: support, actorAccountId: support })).rejects.toMatchObject({ code: 'authz.forbidden' });
  });
});

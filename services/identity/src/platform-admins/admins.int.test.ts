import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeEmail } from '@koovela/platform-email';
import type { Envelope } from '@koovela/platform-outbox';
import { newId } from '@koovela/platform-outbox';
import { can, matrix } from '@koovela/platform-authz';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { PASSWORD, staffDeps, totpAt } from '../__tests__/staff-fixtures.ts';
import { authzContextOf } from '../authz/context.ts';
import { emailSendConsumer } from '../consumer/email-worker.ts';
import { issueSession } from '../sessions/issue.ts';
import { confirmTotpEnrollment, login, startTotpEnrollment } from '../staff/auth.ts';
import { activatePlatformAdmin, createPlatformAdmin, deactivatePlatformAdmin, listPlatformAdmins } from './admins.ts';

// T064 — só o SRE cria e desativa; perfis e níveis; desativação derruba sessões; sem dado de tenant fora de sessão de suporte.
let env: IdentityEnv;
const mail = fakeEmail();
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const deps = () => ({ db: env.db, crypto: env.crypto, revoked: env.revoked, breached: async () => false });
async function activationToken(email: string): Promise<string> {
  const rows = await env.db.selectFrom('identity_outbox').select('payload').where('event_type', '=', 'identity.email.notice_requested.v1').execute();
  const w = emailSendConsumer({ crypto: async () => env.crypto, email: () => mail, links: () => ({ consumer: 'http://app.x', staff: 'http://painel.x', admin: 'http://admin.x' }) });
  for (const r of rows) await w.handle(env.db, (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as Envelope);
  return decodeURIComponent(/token=([^\s]+)/.exec(mail.last(email)?.text ?? '')?.[1] ?? '');
}
/** Cria e ativa (senha + TOTP) uma conta da Gestão. */
async function activeAdmin(email: string, profile: 'support' | 'finance_ops' | 'growth' | 'sre', actor: string | null): Promise<string> {
  const { account_id } = await createPlatformAdmin(deps(), { email, profile, actorAccountId: actor });
  const { mfa_challenge_id } = await activatePlatformAdmin(deps(), { token: await activationToken(email), password: PASSWORD });
  const now = new Date();
  const { secret } = await startTotpEnrollment(staffDeps(env), mfa_challenge_id);
  await confirmTotpEnrollment(staffDeps(env), mfa_challenge_id, await totpAt(secret, now));
  return account_id;
}

describe('contas da Gestão', () => {
  let sre: string;
  it('o primeiro SRE sai pelo bootstrap; ativação define senha e exige o segundo fator no back-office', async () => {
    sre = await activeAdmin('sre1@sintetico.test', 'sre', null);
    const r = await login(staffDeps(env), { email: 'sre1@sintetico.test', password: PASSWORD, surface: 'admin_web' });
    expect(r).toMatchObject({ enrollment_required: false, methods: ['totp', 'recovery_code'] });
    // Painel do estabelecimento não aceita conta da Gestão.
    await expect(login(staffDeps(env), { email: 'sre1@sintetico.test', password: PASSWORD, surface: 'tenant_web' })).rejects.toMatchObject({ code: 'identity.login_failed' });
  });

  it('só o SRE cria e desativa; perfis e nível de suporte', async () => {
    const support = await activeAdmin('sup@sintetico.test', 'support', sre);
    await expect(createPlatformAdmin(deps(), { email: 'x@sintetico.test', profile: 'growth', actorAccountId: support })).rejects.toMatchObject({ code: 'authz.forbidden' });
    await expect(deactivatePlatformAdmin(deps(), { accountId: sre, actorAccountId: support })).rejects.toMatchObject({ code: 'authz.forbidden' });
    await createPlatformAdmin(deps(), { email: 'n2@sintetico.test', profile: 'support', supportLevel: 'n2', actorAccountId: sre });
    await expect(createPlatformAdmin(deps(), { email: 'fin@sintetico.test', profile: 'finance_ops', supportLevel: 'n1', actorAccountId: sre })).rejects.toMatchObject({ status: 400 });
    const list = await listPlatformAdmins(deps());
    expect(list.find((a) => a.email === 'n2@sintetico.test')).toMatchObject({ profile: 'support', support_level: 'n2', state: 'invited', mfa_enrolled: false });
    expect(list.find((a) => a.email === 'sup@sintetico.test')).toMatchObject({ profile: 'support', support_level: 'n1', state: 'active', mfa_enrolled: true });
  });

  it('desativar derruba as sessões, publica o lembrete de rotação e não deixa a Gestão sem SRE', async () => {
    const growth = await activeAdmin('growth@sintetico.test', 'growth', sre);
    const s = await issueSession(env.db, env.key, { subjectKind: 'platform_admin', subjectId: growth, surface: 'admin_web' });
    await deactivatePlatformAdmin(deps(), { accountId: growth, actorAccountId: sre });
    expect(env.revoked.keys.has(`sess:revoked:${s.session_id}`)).toBe(true);
    const ev = await env.db.selectFrom('identity_outbox').select('payload').where('event_type', '=', 'identity.platform_admin.deactivated.v1').execute();
    expect(ev.map((r) => ((typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { data: unknown }).data)).toContainEqual({ account_id: growth, profile: 'growth', rotate_secrets_reminder: true });
    await expect(login(staffDeps(env), { email: 'growth@sintetico.test', password: PASSWORD, surface: 'admin_web' })).rejects.toMatchObject({ code: 'identity.login_failed' });
    await expect(deactivatePlatformAdmin(deps(), { accountId: sre, actorAccountId: sre })).rejects.toMatchObject({ code: 'identity.last_sre' });
  });

  it('nenhum perfil da Gestão lê dado de tenant sem sessão de suporte (REQ-IDN-055)', async () => {
    const T = '0190f0a1-0000-7000-8000-00000000000a';
    for (const profile of ['support', 'growth', 'sre'] as const) {
      const id = await activeAdmin(`${profile}-ro-${newId().slice(0, 8)}@sintetico.test`, profile, sre);
      const ctx = await authzContextOf(env.db, { kind: 'platform_admin', subject_id: id, session_id: newId(), tenant_id: T, auth_time: 0 });
      for (const action of ['schedule.others.view', 'appointment.create', 'care_note.read', 'team.view']) {
        expect(can(matrix, ctx, action, { tenant_id: T, branch_id: 'b1' }), `${profile} ${action}`).not.toBe('allow');
      }
    }
    const row = await env.db.selectFrom('identity_platform_admin_profile').select('state').where('account_id', '=', uuidToBin(sre)).executeTakeFirstOrThrow();
    expect(row.state).toBe('active');
  });
});

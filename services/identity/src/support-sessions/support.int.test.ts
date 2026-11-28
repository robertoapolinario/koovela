import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { can, matrix } from '@koovela/platform-authz';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { addMember, createStaff } from '../__tests__/staff-fixtures.ts';
import { authzContextOf } from '../authz/context.ts';
import { recordPrivileged } from '../authz/privileged.ts';
import { refreshSession } from '../sessions/refresh.ts';
import { endByTenant, expireSupportSessions, listForTenant, onTenantState, openSupportSession } from './sessions.ts';

// T070 — justificativa, prazo, ações permitidas, registro por requisição, só leitura, sem consumidor, só Suporte/SRE.
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const T = '0190f0a1-0000-7000-8000-00000000000a';
const NOW = new Date('2026-11-28T12:00:00Z');
const deps = (now = NOW) => ({ db: env.db, crypto: env.crypto, key: env.key, revoked: env.revoked, now: () => now });

async function agent(profile: 'support' | 'sre' | 'growth' | 'finance_ops' = 'support', mfa = true): Promise<string> {
  const s = await createStaff(env, { kind: 'platform_admin', ...(mfa ? { totpSecret: 'JBSWY3DPEHPK3PXP' } : {}) });
  await env.db.insertInto('identity_platform_admin_profile').values({ account_id: uuidToBin(s.account), profile, support_level: profile === 'support' ? 'n1' : null, created_by: Buffer.alloc(16), state: 'active' }).execute();
  return s.account;
}

describe('sessão de suporte', () => {
  it('justificativa com menos de 20 caracteres ou com dado pessoal é recusada', async () => {
    const a = await agent();
    await expect(openSupportSession(deps(), { agentAccountId: a, tenantId: T, justification: 'curta demais' })).rejects.toMatchObject({ code: 'identity.justification_too_short' });
    await expect(openSupportSession(deps(), { agentAccountId: a, tenantId: T, justification: 'cliente maria@exemplo.com pediu ajuda' })).rejects.toMatchObject({ code: 'identity.justification_pii' });
  });

  it('só Suporte ou SRE, ativos e com segundo fator, abrem sessão', async () => {
    await expect(openSupportSession(deps(), { agentAccountId: await agent('growth'), tenantId: T, justification: 'Chamado 1234: agenda não abre' })).rejects.toMatchObject({ code: 'authz.forbidden' });
    await expect(openSupportSession(deps(), { agentAccountId: await agent('support', false), tenantId: T, justification: 'Chamado 1234: agenda não abre' })).rejects.toMatchObject({ code: 'authz.forbidden' });
    const staff = await createStaff(env);
    await expect(openSupportSession(deps(), { agentAccountId: staff.account, tenantId: T, justification: 'Chamado 1234: agenda não abre' })).rejects.toMatchObject({ code: 'authz.forbidden' });
    await expect(openSupportSession(deps(), { agentAccountId: await agent('sre'), tenantId: T, justification: 'Chamado 1234: agenda não abre' })).resolves.toMatchObject({ kind: 'support' });
  });

  it('30 min por padrão, no máximo 60, sem renovação além do fim; expiração derruba a credencial', async () => {
    const a = await agent();
    await expect(openSupportSession(deps(), { agentAccountId: a, tenantId: T, justification: 'Chamado 1234: agenda não abre', durationMinutes: 61 })).rejects.toMatchObject({ status: 400 });
    const s = await openSupportSession(deps(), { agentAccountId: a, tenantId: T, justification: 'Chamado 1234: agenda não abre' });
    expect(new Date(s.expires_at).getTime() - NOW.getTime()).toBe(30 * 60_000);
    // Refresh dentro do prazo passa; depois do fim, não.
    await expect(refreshSession({ db: env.db, key: env.key, revoked: env.revoked, now: () => new Date(NOW.getTime() + 10 * 60_000) }, s.refresh_token)).resolves.toBeTruthy();
    expect(await expireSupportSessions(deps(new Date(NOW.getTime() + 31 * 60_000)))).toBeGreaterThanOrEqual(1);
    expect(env.revoked.keys.size).toBeGreaterThan(0);
    const row = await env.db.selectFrom('identity_support_session').select(['end_reason']).where('support_session_id', '=', uuidToBin(s.support_session_id)).executeTakeFirstOrThrow();
    expect(row.end_reason).toBe('expired');
  });

  it('só ações allow_in_support_session; anotação, recebedor, estorno, papéis e segundo fator negados', async () => {
    const a = await agent();
    const s = await openSupportSession(deps(), { agentAccountId: a, tenantId: T, justification: 'Chamado 1234: agenda não abre' });
    const ctx = await authzContextOf(env.db, { kind: 'support', subject_id: s.support_session_id, session_id: s.session_id, tenant_id: T, support_session_id: s.support_session_id, auth_time: 0 }, NOW);
    expect(ctx).toMatchObject({ support_session: true, tenant_id: T, roles: [{ role: 'support' }] });
    for (const ok of ['appointment.create', 'appointment.cancel', 'schedule.others.view', 'schedule.own.view']) expect(can(matrix, ctx, ok, { tenant_id: T }), ok).toBe('allow');
    for (const no of ['care_note.read', 'payout.recipient.manage', 'payment.refund', 'team.update_role', 'team.invite', 'session.step_up', 'consumer.profile.read']) {
      expect(can(matrix, ctx, no, { tenant_id: T }), no).not.toBe('allow');
    }
  });

  it('cada requisição vira registro privilegiado ligado à sessão; o Proprietário vê a lista com as ações e encerra', async () => {
    const owner = await createStaff(env);
    await addMember(env, owner.person, T, 'owner');
    const a = await agent();
    const s = await openSupportSession(deps(), { agentAccountId: a, tenantId: T, justification: 'Chamado 4321: comissão errada' });
    const actor = { kind: 'support' as const, subject_id: s.support_session_id, session_id: s.session_id, tenant_id: T, support_session_id: s.support_session_id, auth_time: 0 };
    await recordPrivileged(env.db, actor, a, { action: 'schedule.others.view', result: 'allowed', ip: '203.0.113.1', request_id: newId(), profile: 'support' });
    await recordPrivileged(env.db, actor, a, { action: 'payment.refund', result: 'denied', ip: '203.0.113.1', request_id: newId(), profile: 'support' });
    const mine = (await listForTenant({ db: env.db, crypto: env.crypto }, T)).find((x) => x.support_session_id === s.support_session_id);
    expect(mine?.actions.map((x) => `${x.action}:${x.result}`)).toEqual(['schedule.others.view:allowed', 'payment.refund:denied']);
    // E-mail ao Proprietário na abertura.
    const notices = await env.db.selectFrom('identity_outbox').select('payload').where('event_type', '=', 'identity.email.notice_requested.v1').execute();
    expect(notices.some((n) => JSON.stringify(n.payload).includes('support_opened'))).toBe(true);
    await endByTenant(deps(), { tenantId: T, supportSessionId: s.support_session_id });
    expect(env.revoked.keys.has(`sess:revoked:${s.session_id}`)).toBe(true);
    await expect(endByTenant(deps(), { tenantId: '0190f0a1-0000-7000-8000-0000000000ff', supportSessionId: s.support_session_id })).rejects.toMatchObject({ status: 404 });
  });

  it('tenant suspenso → sessão só leitura (aberta antes ou depois)', async () => {
    const T2 = '0190f0a1-0000-7000-8000-00000000002b';
    const a = await agent();
    const before = await openSupportSession(deps(), { agentAccountId: a, tenantId: T2, justification: 'Chamado 9999: revisão de agenda', scope: 'read_write' });
    expect(before.read_only).toBe(false);
    await onTenantState(env.db, T2, 'suspended', NOW);
    const after = await openSupportSession(deps(), { agentAccountId: a, tenantId: T2, justification: 'Chamado 9999: revisão de agenda', scope: 'read_write' });
    expect(after.read_only).toBe(true); // suspenso força leitura
    const ctx = await authzContextOf(env.db, { kind: 'support', subject_id: before.support_session_id, session_id: before.session_id, tenant_id: T2, auth_time: 0 }, NOW);
    expect(ctx.read_only).toBe(true);
    await onTenantState(env.db, T2, 'active', NOW);
    expect((await authzContextOf(env.db, { kind: 'support', subject_id: before.support_session_id, session_id: before.session_id, tenant_id: T2, auth_time: 0 }, NOW)).read_only).toBe(false);
  });

  it('escopo: somente leitura é o padrão (G05)', async () => {
    const a = await agent();
    expect((await openSupportSession(deps(), { agentAccountId: a, tenantId: T, justification: 'Chamado 5555: conferir agenda' })).read_only).toBe(true);
    expect((await openSupportSession(deps(), { agentAccountId: a, tenantId: T, justification: 'Chamado 5555: conferir agenda', scope: 'read_write' })).read_only).toBe(false);
  });

  it('não existe sessão de suporte em conta de consumidor (REQ-IDN-064)', async () => {
    // A sessão é sempre de um tenant; a credencial de suporte não alcança rota de consumidor.
    const a = await agent();
    const s = await openSupportSession(deps(), { agentAccountId: a, tenantId: T, justification: 'Chamado 1234: agenda não abre' });
    const ctx = await authzContextOf(env.db, { kind: 'support', subject_id: s.support_session_id, session_id: s.session_id, tenant_id: T, auth_time: 0 }, NOW);
    for (const action of ['consumer.profile.read', 'consumer.profile.update', 'consumer.account.delete']) expect(can(matrix, ctx, action)).not.toBe('allow');
  });
});

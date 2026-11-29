import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidToBin } from '@koovela/platform-tenancy';
import { jsonList } from '../db.ts';
import type { Envelope } from '@koovela/platform-outbox';
import { fakeEmail } from '@koovela/platform-email';
import { addMember, createStaff } from '../__tests__/staff-fixtures.ts';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { emailSendConsumer } from '../consumer/email-worker.ts';
import { issueSession } from '../sessions/issue.ts';
import { acceptInvitation, createInvitation, INVITATION_TTL_MS } from './invitations.ts';
import { listTeam, removeMember, revokeMemberSessions, updateMember } from './memberships.ts';

// T049 — convites de 7 dias e uso único, último Proprietário, remoção e "encerrar sessões" (REQ-IDN-024/025/032).
let env: IdentityEnv;
const mail = fakeEmail();
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const T = '0190f0a1-0000-7000-8000-00000000000a';
const ok = async () => false;
const inv = (now = new Date()) => ({ db: env.db, crypto: env.crypto, breached: ok, now: () => now });
const team = () => ({ db: env.db, crypto: env.crypto, revoked: env.revoked });

async function tokenFor(email: string): Promise<string> {
  const rows = await env.db.selectFrom('identity_outbox').select('payload').where('event_type', '=', 'identity.email.notice_requested.v1').execute();
  const worker = emailSendConsumer({ crypto: async () => env.crypto, email: () => mail, links: () => ({ consumer: 'http://app.koovela.localhost', staff: 'http://painel.koovela.localhost' }) });
  for (const r of rows) await worker.handle(env.db, (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as Envelope);
  return decodeURIComponent(/token=([^\s]+)/.exec(mail.last(email)?.text ?? '')?.[1] ?? '');
}

async function sessionOf(account: string) {
  return issueSession(env.db, env.key, { subjectKind: 'staff', subjectId: account, surface: 'tenant_web', activeTenantId: T });
}

describe('equipe', () => {
  it('convite vale 7 dias e uma única vez; registra quem aceitou e quando', async () => {
    const owner = await createStaff(env);
    await addMember(env, owner.person, T, 'owner');
    await createInvitation(inv(), { tenantId: T, email: 'recepcao@sintetico.test', role: 'receptionist', branchIds: ['b1'], invitedBy: owner.account });
    const token = await tokenFor('recepcao@sintetico.test');
    const r = await acceptInvitation(inv(), { token, displayName: 'Recepção Um', password: 'uma senha boa e longa' });
    expect(r).toMatchObject({ tenant_id: T, enrollment_required: true, mfa_challenge_id: expect.any(String) });
    await expect(acceptInvitation(inv(), { token, displayName: 'Outra', password: 'uma senha boa e longa' })).rejects.toMatchObject({ code: 'identity.invitation_expired' });
    const view = await listTeam({ db: env.db, crypto: env.crypto }, T);
    expect(view.invitations.find((i) => i.email === 'recepcao@sintetico.test')).toMatchObject({ state: 'accepted', accepted_by: 'Recepção Um', accepted_at: expect.any(String) });
    expect(view.members.find((m) => m.display_name === 'Recepção Um')).toMatchObject({ role: 'receptionist', branch_ids: ['b1'] });
    // Vencido em 7 dias.
    await createInvitation(inv(), { tenantId: T, email: 'atrasado@sintetico.test', role: 'professional', invitedBy: owner.account });
    const late = await tokenFor('atrasado@sintetico.test');
    await expect(acceptInvitation(inv(new Date(Date.now() + INVITATION_TTL_MS + 1000)), { token: late, displayName: 'X', password: 'uma senha boa e longa' })).rejects.toMatchObject({ code: 'identity.invitation_expired' });
  });

  it('o mesmo e-mail com conta reaproveita a pessoa (uma pessoa, um login)', async () => {
    const existing = await createStaff(env, { email: 'colab@sintetico.test' });
    await createInvitation(inv(), { tenantId: T, email: 'colab@sintetico.test', role: 'professional', invitedBy: existing.account });
    const r = await acceptInvitation(inv(), { token: await tokenFor('colab@sintetico.test') });
    expect(r).toEqual({ tenant_id: T, enrollment_required: false });
    const people = await env.db.selectFrom('identity_tenant_membership').select('person_id').where('tenant_id', '=', uuidToBin(T)).where('person_id', '=', uuidToBin(existing.person)).execute();
    expect(people).toHaveLength(1);
  });

  it('remover ou rebaixar o último Proprietário é recusado', async () => {
    const T3 = '0190f0a1-0000-7000-8000-00000000003a';
    const o = await createStaff(env);
    const m = await addMember(env, o.person, T3, 'owner');
    await expect(removeMember(team(), { tenantId: T3, membershipId: m, actorAccountId: o.account })).rejects.toMatchObject({ code: 'identity.last_owner', status: 409 });
    await expect(updateMember(team(), { tenantId: T3, membershipId: m, patch: { role: 'manager', branch_ids: ['b'] }, actorAccountId: o.account })).rejects.toMatchObject({ code: 'identity.last_owner' });
    const o2 = await createStaff(env);
    await addMember(env, o2.person, T3, 'owner');
    await expect(removeMember(team(), { tenantId: T3, membershipId: m, actorAccountId: o2.account })).resolves.toBeUndefined();
  });

  it('remover o papel derruba as sessões do membro no tenant (lista de revogação)', async () => {
    const r = await createStaff(env);
    const m = await addMember(env, r.person, T, 'receptionist', ['b1']);
    const s = await sessionOf(r.account);
    await removeMember(team(), { tenantId: T, membershipId: m, actorAccountId: r.account });
    expect(env.revoked.keys.has(`sess:revoked:${s.session_id}`)).toBe(true);
    const row = await env.db.selectFrom('identity_session').select('revoked_reason').where('session_id', '=', uuidToBin(s.session_id)).executeTakeFirstOrThrow();
    expect(row.revoked_reason).toBe('role_removed');
  });

  it('o Proprietário encerra as sessões de um membro sem tirar o papel', async () => {
    const p = await createStaff(env);
    const m = await addMember(env, p.person, T, 'professional');
    const s1 = await sessionOf(p.account);
    const s2 = await sessionOf(p.account);
    expect(await revokeMemberSessions(team(), { tenantId: T, membershipId: m })).toBe(2);
    expect(env.revoked.keys.has(`sess:revoked:${s1.session_id}`) && env.revoked.keys.has(`sess:revoked:${s2.session_id}`)).toBe(true);
    const still = await env.db.selectFrom('identity_tenant_membership').select('state').where('membership_id', '=', uuidToBin(m)).executeTakeFirstOrThrow();
    expect(still.state).toBe('active');
  });

  it('vínculo de outro tenant responde 404; mudança de papel incrementa a versão', async () => {
    const p = await createStaff(env);
    const m = await addMember(env, p.person, T, 'manager', ['b1']);
    await expect(removeMember(team(), { tenantId: '0190f0a1-0000-7000-8000-0000000000ff', membershipId: m, actorAccountId: p.account })).rejects.toMatchObject({ status: 404 });
    const before = await env.db.selectFrom('identity_tenant_membership').select('version').where('membership_id', '=', uuidToBin(m)).executeTakeFirstOrThrow();
    await updateMember(team(), { tenantId: T, membershipId: m, patch: { grants: ['manager.billing.view', 'invalida'] }, actorAccountId: p.account });
    const row = await env.db.selectFrom('identity_tenant_membership').select(['version', 'grants']).where('membership_id', '=', uuidToBin(m)).executeTakeFirstOrThrow();
    expect(Number(row.version)).toBe(Number(before.version) + 1);
    expect(jsonList(row.grants)).toEqual(['manager.billing.view']);
  });
});

import { readAuditOutbox, type AuditCoverage, type AuditHarness, type AuditProfile } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from './__tests__/identity-env.ts';
import { addMember, createStaff } from './__tests__/staff-fixtures.ts';
import { SYSTEM_ACTOR, type IdentityAudit } from './audit.ts';
import { createPlatformAdmin, deactivatePlatformAdmin } from './platform-admins/admins.ts';
import { resetSecondFactor } from './staff/mfa-reset.ts';
import { newTotpSecret } from './staff/totp.ts';
import { endByAgent, endByTenant, openSupportSession } from './support-sessions/sessions.ts';
import { createInvitation, SYSTEM_INVITER } from './team/invitations.ts';
import { grantTenantOwner } from './team/tenant-owner.ts';
import { removeMember, revokeMemberSessions, updateMember } from './team/memberships.ts';

/**
 * Cenários do teste gerado de cobertura de auditoria do `identity` (spec 004, T013/T067): cada ação
 * auditada com rota, executada no domínio real com o contexto de auditoria que a rota monta.
 */
interface Harness extends AuditHarness {
  readonly env: IdentityEnv;
  admin(profile: 'sre' | 'support' | 'growth'): Promise<string>;
}

const T = '0190f0a1-0000-7000-8000-00000000000a';
const audit = (actorId: string, profile: AuditProfile, o: Partial<IdentityAudit> = {}): IdentityAudit => ({ actorId, profile, ip: '203.0.113.20', requestId: newId(), correlationId: newId(), tenantId: T, ...o });
const breached = async () => false;
const deps = (h: Harness) => ({ db: h.env.db, crypto: h.env.crypto, revoked: h.env.revoked, breached, key: h.env.key });
const email = () => `${newId()}@sintetico.test`;

export const auditCoverage: AuditCoverage<Harness> = {
  async setup() {
    const env = await startIdentity();
    return {
      env,
      auditRecords: () => readAuditOutbox(env.db, 'identity'),
      async admin(profile) {
        const a = await createStaff(env, { kind: 'platform_admin', totpSecret: newTotpSecret() });
        await env.db.insertInto('identity_platform_admin_profile').values({ account_id: uuidToBin(a.account), profile, support_level: profile === 'support' ? 'n2' : null, created_by: uuidToBin(a.account), state: 'active' }).execute();
        return a.account;
      },
      stop: () => env.stop(),
    };
  },
  scenarios: {
    async 'team.invite'(h) {
      const owner = newId();
      await createInvitation(deps(h), { tenantId: T, email: email(), role: 'professional', invitedBy: owner, audit: audit(owner, 'owner') });
    },
    async 'team.update_role'(h) {
      const s = await createStaff(h.env);
      const m = await addMember(h.env, s.person, T, 'professional');
      const owner = newId();
      await updateMember(deps(h), { tenantId: T, membershipId: m, patch: { role: 'receptionist', branch_ids: [newId()] }, actorAccountId: owner, audit: audit(owner, 'owner') });
    },
    async 'team.remove'(h) {
      const s = await createStaff(h.env);
      const m = await addMember(h.env, s.person, T, 'professional');
      const owner = newId();
      await removeMember(deps(h), { tenantId: T, membershipId: m, actorAccountId: owner, audit: audit(owner, 'owner') });
    },
    async 'team.revoke_sessions'(h) {
      const s = await createStaff(h.env);
      const m = await addMember(h.env, s.person, T, 'professional');
      await revokeMemberSessions(deps(h), { tenantId: T, membershipId: m, audit: audit(newId(), 'owner') });
    },
    async 'platform_admin.create'(h) {
      const sre = await h.admin('sre');
      await createPlatformAdmin(deps(h), { email: email(), profile: 'growth', actorAccountId: sre, audit: audit(sre, 'sre', { tenantId: null }) });
    },
    async 'platform_admin.deactivate'(h) {
      const sre = await h.admin('sre');
      const target = await h.admin('growth');
      await deactivatePlatformAdmin(deps(h), { accountId: target, actorAccountId: sre, audit: audit(sre, 'sre', { tenantId: null }) });
    },
    async 'staff.mfa.reset'(h) {
      const support = await h.admin('support');
      const s = await createStaff(h.env, { totpSecret: newTotpSecret() });
      await resetSecondFactor(deps(h), { accountId: s.account, actorAccountId: support, audit: audit(support, 'support', { tenantId: null, justification: 'Chamado 42: identidade confirmada por vídeo' }) });
    },
    async 'support_session.open'(h) {
      const agent = await h.admin('support');
      await openSupportSession(deps(h), { agentAccountId: agent, tenantId: T, justification: 'Chamado 77: agenda não carrega para a equipe', audit: audit(agent, 'support') });
    },
    async 'support_session.end_by_agent'(h) {
      const agent = await h.admin('support');
      const s = await openSupportSession(deps(h), { agentAccountId: agent, tenantId: T, justification: 'Chamado 78: conferir configuração da agenda' });
      await endByAgent(deps(h), { agentAccountId: agent, supportSessionId: s.support_session_id, audit: audit(agent, 'support') });
    },
    async 'support_session.end_by_tenant'(h) {
      const agent = await h.admin('support');
      const s = await openSupportSession(deps(h), { agentAccountId: agent, tenantId: T, justification: 'Chamado 79: conferir configuração da agenda' });
      await endByTenant(deps(h), { tenantId: T, supportSessionId: s.support_session_id, audit: audit(newId(), 'owner') });
    },
    async 'internal.identity.platform_admin_bootstrap'(h) {
      await createPlatformAdmin(deps(h), { email: email(), profile: 'sre', actorAccountId: null, audit: audit(SYSTEM_ACTOR, 'system', { tenantId: null }) });
    },
    async 'internal.identity.owner_invite'(h) {
      await createInvitation(deps(h), { tenantId: T, email: email(), role: 'owner', invitedBy: SYSTEM_INVITER, audit: audit(SYSTEM_ACTOR, 'system'), auditAction: 'internal.identity.owner_invite' });
    },
    async 'internal.identity.tenant_owner_grant'(h) {
      const s = await createStaff(h.env);
      await grantTenantOwner({ db: h.env.db }, { tenantId: newId(), accountId: s.account, roles: ['owner', 'professional'] }, audit(SYSTEM_ACTOR, 'system'));
    },
  },
};

import type { FastifyInstance } from 'fastify';
import { globalKey } from '@koovela/platform-tenancy';
import fp from 'fastify-plugin';
import type { Kysely } from 'kysely';
import { verifyOtpAndSignIn } from './consumer/stage1.ts';
import type { IdentityCrypto } from './crypto.ts';
import type { IdentityDb } from './db.ts';
import { authRoutes } from './http/auth.ts';
import { internalRoutes } from './http/internal.ts';
import { consumerRoutes } from './http/consumer.ts';
import { gatewayInternalRoutes } from './http/gateway-internal.ts';
import { staffRoutes } from './http/staff.ts';
import { platformAdminRoutes } from './http/platform-admins.ts';
import { supportRoutes } from './http/support.ts';
import { meRoutes } from './http/me.ts';
import { mySessions, revokeMine } from './sessions/mine.ts';
import { deleteAccount, requestDeletionOtp, type FutureAppointments } from './consumer/deletion.ts';
import { confirmPhoneChange, startPhoneChange } from './consumer/phone-change.ts';
import { truncateIp } from './otp/request.ts';
import { endByAgent, endByTenant, listForAgent, listForTenant, openSupportSession, type SupportDeps } from './support-sessions/sessions.ts';
import { activatePlatformAdmin, createPlatformAdmin, deactivatePlatformAdmin, listPlatformAdmins, profileOf } from './platform-admins/admins.ts';
import { confirmTotpEnrollment, login, mfa, passkeyOptions, passkeyVerify, startTotpEnrollment, stepUp, switchTenant, type StaffAuthDeps } from './staff/auth.ts';
import type { BreachCheck } from './staff/password.ts';
import { resetSecondFactor } from './staff/mfa-reset.ts';
import type { RelyingParty } from './staff/webauthn.ts';
import { acceptInvitation, createInvitation, listAcceptedInvitations, revokeInvitation, SYSTEM_INVITER } from './team/invitations.ts';
import { grantTenantOwner } from './team/tenant-owner.ts';
import { confirmStaffSignup, requestStaffSignup } from './staff/signup.ts';
import { listTeam, removeMember, resolvePeople, revokeMemberSessions, revokeRoleByPerson, updateMember, type TeamDeps } from './team/memberships.ts';
import { authzContextOf } from './authz/context.ts';
import { publishProvisionalAudit, recordPrivileged } from './authz/privileged.ts';
import { confirmEmail, getProfile, updateProfile } from './consumer/stage2.ts';
import { listStaffContacts, listStaffNames } from './team/contacts.ts';
import { getConsumerContact } from './consumer/contact.ts';
import { preRegisterConsumer } from './consumer/pre-register.ts';
import { lookupConsumerByPhone } from './consumer/lookup.ts';
import { recordOtpRequest, registerSmsBudgetGauges, type SmsBudgetSource } from './metrics.ts';
import { deliveryOf, recordDelivery } from './otp/delivery.ts';
import type { LimitDeps } from './otp/rate-limit.ts';
import { issueAppointmentManageOtp, verifyAppointmentManageOtp } from './otp/appointment-manage.ts';
import { issueCareConsentOtp, verifyCareConsentOtp } from './otp/care-consent.ts';
import { requestOtp } from './otp/request.ts';
import { refreshSession } from './sessions/refresh.ts';
import type { RevocationList } from './sessions/revoke.ts';
import { jwksOf, type SigningKey } from './sessions/tokens.ts';
import { breachFromConfig, cryptoFor, gatewayTokenFromConfig, rpFromConfig, limitsFromConfig, serviceTokenFromConfig, smsBudgetFromConfig, sharedRedis, signingKeysFromConfig, webhookSecretFromConfig } from './wiring.ts';

export interface IdentityPluginOptions {
  /** Conexão do `identity` em `koovela_identity` (DomainModule.database, com o guarda de PII). */
  readonly db: Kysely<IdentityDb>;
  /** Chaves de assinatura (a primeira assina; todas aparecem no JWKS). Padrão: da configuração. */
  readonly signingKeys?: readonly SigningKey[];
  /** Testes: dependências prontas (senão, da configuração). */
  readonly crypto?: IdentityCrypto;
  readonly limits?: LimitDeps;
  readonly revoked?: RevocationList;
  readonly webhookSecret?: string;
  readonly serviceToken?: string;
  /** Credencial do gateway (aceitar `X-Koovela-Actor`). Padrão: GATEWAY_SERVICE_TOKEN. */
  readonly gatewayToken?: string;
  readonly otpMinDurationMs?: number;
  /** Agendamentos futuros (projeção da 009); padrão: nenhum. */
  readonly appointments?: FutureAppointments;
  readonly rp?: RelyingParty;
  readonly breached?: BreachCheck;
  /** Apaga chaves do cache de autorização (Redis do gateway). Padrão: Redis da configuração. */
  readonly dropCache?: (keys: string[]) => Promise<unknown>;
  /** Medidas do teto de SMS (T032); `false` nos testes que não as usam. Padrão: da configuração. */
  readonly smsBudget?: SmsBudgetSource | false;
}

/**
 * Plugin do domínio carregado pelo `core` (D44):
 *   - interno (só pela rede dos hosts; o gateway responde 404 a /v1/internal vindo da borda): o JWKS
 *     que o gateway usa para validar os JWT (T014/T016);
 *   - interno com credencial de serviço: pré-cadastro do consumidor (T091);
 *   - público: OTP, confirmação, refresh e webhook de entrega do SMS (US1, T030).
 */
export const identityPlugin = fp(
  async (app: FastifyInstance, opts: IdentityPluginOptions) => {
    const keys = (): readonly SigningKey[] => opts.signingKeys ?? signingKeysFromConfig();
    const crypto = () => (opts.crypto ? Promise.resolve(opts.crypto) : cryptoFor(opts.db));
    let limits: LimitDeps | undefined = opts.limits;
    const revoked = (): RevocationList => opts.revoked ?? sharedRedis();
    if (opts.smsBudget !== false) registerSmsBudgetGauges(opts.smsBudget ?? smsBudgetFromConfig());

    app.get('/v1/internal/identity/jwks', async (_req, reply) => {
      void reply.header('cache-control', 'public, max-age=300');
      return jwksOf(keys());
    });

    // US4: contexto de autorização e registro privilegiado para o gateway (T043/T045).
    await app.register(gatewayInternalRoutes, {
      gatewayToken: () => opts.gatewayToken ?? gatewayTokenFromConfig(),
      service: {
        context: (actor) => authzContextOf(opts.db, actor),
        async record(actor, entry) {
          const ctx = await authzContextOf(opts.db, actor);
          return recordPrivileged(opts.db, actor, actor.kind === 'support' ? ctx.subject_id : actor.subject_id, entry);
        },
      },
    });

    // US3: equipe — entrada, segundo fator, troca de tenant, equipe e convites (T054).
    const staffDeps = async (): Promise<StaffAuthDeps> => ({ db: opts.db, crypto: await crypto(), key: keys()[0] as SigningKey, rp: opts.rp ?? rpFromConfig(), revoked: revoked() });
    const teamDeps = async (): Promise<TeamDeps> => ({
      db: opts.db,
      crypto: await crypto(),
      revoked: revoked(),
      dropCache:
        opts.dropCache ??
        (async (k) => {
          for (const x of k) await sharedRedis().unlink(globalKey(x));
        }),
    });
    const invDeps = async () => ({ db: opts.db, crypto: await crypto(), breached: opts.breached ?? breachFromConfig() });
    await app.register(staffRoutes, {
      gatewayToken: () => opts.gatewayToken ?? gatewayTokenFromConfig(),
      service: {
        login: async (i) => login(await staffDeps(), i),
        mfa: async (i) => mfa(await staffDeps(), i),
        startTotp: async (id) => startTotpEnrollment(await staffDeps(), id),
        confirmTotp: async (id, code) => confirmTotpEnrollment(await staffDeps(), id, code),
        passkeyOptions: async (i) => passkeyOptions(await staffDeps(), i),
        passkeyVerify: async (i) => passkeyVerify(await staffDeps(), i as Parameters<typeof passkeyVerify>[1]),
        stepUp: async (a, i) => stepUp(await staffDeps(), { sessionId: a.session_id, accountId: a.subject_id, method: i.method, code: i.code }),
        switchTenant: async (a, tenantId) => switchTenant(await staffDeps(), { sessionId: a.session_id, accountId: a.subject_id, tenantId }),
        team: async (tenantId) => listTeam(await teamDeps(), tenantId),
        invite: async (a, i, audit) => createInvitation(await invDeps(), { tenantId: a.tenant_id, email: i.email, role: i.role, branchIds: i.branchIds, invitedBy: a.subject_id, audit }),
        revokeInvitation: async (tenantId, invitationId) => revokeInvitation({ db: opts.db }, { tenantId, invitationId }),
        updateMember: async (a, membershipId, patch, audit) => updateMember(await teamDeps(), { tenantId: a.tenant_id, membershipId, patch, actorAccountId: a.subject_id, audit }),
        removeMember: async (a, membershipId, audit) => removeMember(await teamDeps(), { tenantId: a.tenant_id, membershipId, actorAccountId: a.subject_id, audit }),
        revokeMemberSessions: async (tenantId, membershipId, audit) => {
          await revokeMemberSessions(await teamDeps(), { tenantId, membershipId, audit });
        },
        accept: async (token, i) => acceptInvitation(await invDeps(), { token, displayName: i.displayName, password: i.password, ...(i.surface ? { surface: i.surface } : {}) }),
        signup: async (i) => {
          limits ??= limitsFromConfig();
          await requestStaffSignup({ db: opts.db, crypto: await crypto(), limits, breached: opts.breached ?? breachFromConfig(), minDurationMs: opts.otpMinDurationMs }, i);
        },
        confirmSignup: async (token, surface) => confirmStaffSignup({ db: opts.db, crypto: await crypto() }, { token, surface }),
      },
    });

    // US7: contas da Gestão (T066).
    const adminDeps = async () => ({ db: opts.db, crypto: await crypto(), revoked: revoked(), breached: opts.breached ?? breachFromConfig() });
    await app.register(platformAdminRoutes, {
      gatewayToken: () => opts.gatewayToken ?? gatewayTokenFromConfig(),
      service: {
        list: async () => listPlatformAdmins(await adminDeps()),
        create: async (actor, i, audit) => createPlatformAdmin(await adminDeps(), { ...i, actorAccountId: actor, audit }),
        deactivate: async (actor, accountId, audit) => deactivatePlatformAdmin(await adminDeps(), { accountId, actorAccountId: actor, audit }),
        me: async (accountId) => (await listPlatformAdmins(await adminDeps())).find((a) => a.account_id === accountId && a.state === 'active'),
        activate: async (token, password) => activatePlatformAdmin(await adminDeps(), { token, password }),
        resetMfa: async (actor, accountId, audit) => resetSecondFactor({ db: opts.db, revoked: revoked() }, { accountId, actorAccountId: actor, audit }),
      },
    });

    // US5: sessão de suporte (T074).
    const supportDeps = async (): Promise<SupportDeps> => ({ ...(await teamDeps()), key: keys()[0] as SigningKey });
    await app.register(supportRoutes, {
      gatewayToken: () => opts.gatewayToken ?? gatewayTokenFromConfig(),
      service: {
        open: async (agent, i, audit) => openSupportSession(await supportDeps(), { agentAccountId: agent, ...i, audit }),
        listOwn: async (agent) => listForAgent(await supportDeps(), agent),
        endByAgent: async (agent, id, audit) => endByAgent(await supportDeps(), { agentAccountId: agent, supportSessionId: id, audit: audit && { ...audit, profile: (await profileOf(opts.db, agent)) === 'sre' ? 'sre' : 'support' } }),
        listForTenant: async (tenantId) => listForTenant(await supportDeps(), tenantId),
        active: async (tenantId) => (await listForTenant(await supportDeps(), tenantId, { activeOnly: true }))[0] ?? null,
        endByTenant: async (tenantId, id, audit) => endByTenant(await supportDeps(), { tenantId, supportSessionId: id, audit }),
      },
    });

    // US8: aparelhos conectados, exclusão da conta e troca de número (T081).
    await app.register(meRoutes, {
      gatewayToken: () => opts.gatewayToken ?? gatewayTokenFromConfig(),
      service: {
        sessions: (actor) => mySessions(opts.db, actor),
        revoke: (actor, id) => revokeMine({ db: opts.db, revoked: revoked() }, actor, id),
        deletionOtp: async (consumerId, ip) => {
          limits ??= limitsFromConfig();
          return requestDeletionOtp({ db: opts.db, crypto: await crypto(), revoked: revoked(), limits }, consumerId, truncateIp(ip), ip);
        },
        deleteAccount: async (consumerId, i) => deleteAccount({ db: opts.db, crypto: await crypto(), revoked: revoked(), ...(opts.appointments ? { appointments: opts.appointments } : {}) }, { consumerId, ...i }),
        startPhoneChange: async (consumerId, i) => {
          limits ??= limitsFromConfig();
          return startPhoneChange({ db: opts.db, crypto: await crypto(), limits }, { consumerId, newPhone: i.newPhone, ipTrunc: truncateIp(i.ip), ip: i.ip });
        },
        confirmPhoneChange: async (consumerId, i) => confirmPhoneChange({ db: opts.db, crypto: await crypto() }, { consumerId, ...i }),
      },
    });

    // US2: perfil e etapa 2 do consumidor (T036) e confirmação de e-mail (T035).
    await app.register(consumerRoutes, {
      gatewayToken: () => opts.gatewayToken ?? gatewayTokenFromConfig(),
      service: {
        get: async (id) => getProfile({ db: opts.db, crypto: await crypto() }, id),
        update: async (id, patch) => updateProfile({ db: opts.db, crypto: await crypto() }, id, patch),
        confirmEmail: async (token) => confirmEmail({ db: opts.db, crypto: await crypto() }, token),
      },
    });

    // T091: pré-cadastro pela equipe (spec 009), com credencial de serviço, num escopo próprio.
    await app.register(internalRoutes, {
      token: () => opts.serviceToken ?? serviceTokenFromConfig(),
      service: {
        preRegister: async (input) => preRegisterConsumer({ db: opts.db, crypto: await crypto() }, input),
        lookupByPhone: async (input) => lookupConsumerByPhone({ db: opts.db, crypto: await crypto() }, input.phone),
        consumerContact: async (id, tenantId) => getConsumerContact({ db: opts.db, crypto: await crypto() }, id, tenantId),
        bootstrapSre: async (i, audit) => createPlatformAdmin(await adminDeps(), { email: i.email, displayName: i.displayName, profile: 'sre', actorAccountId: null, audit }),
        exportProvisionalAudit: () => publishProvisionalAudit(opts.db),
        grantTenantOwner: async (i, audit) => grantTenantOwner({ db: opts.db, dropCache: (await teamDeps()).dropCache }, i, audit),
        inviteOwner: async (i, audit) => createInvitation(await invDeps(), { tenantId: i.tenantId, email: i.email, role: 'owner', invitedBy: SYSTEM_INVITER, audit, auditAction: 'internal.identity.owner_invite' }),
        resolvePeople: async (ids) => resolvePeople({ db: opts.db, crypto: await crypto() }, ids),
        acceptedInvitations: async (tenantId) => listAcceptedInvitations(opts.db, tenantId),
        staffContacts: async (input) => listStaffContacts({ db: opts.db, crypto: await crypto() }, input),
        staffNames: async (input) => listStaffNames({ db: opts.db, crypto: await crypto() }, input),
        inviteStaff: async (i, audit) => createInvitation(await invDeps(), { tenantId: i.tenantId, email: i.email, role: i.role, branchIds: i.branchIds, invitedBy: i.invitedBy, audit, auditAction: 'team.invite' }),
        revokeStaffRole: async (i, audit) => revokeRoleByPerson(await teamDeps(), { ...i, audit }),
        issueCareConsentOtp: async (i) => {
          limits ??= limitsFromConfig();
          return issueCareConsentOtp({ db: opts.db, crypto: await crypto(), limits }, i);
        },
        verifyCareConsentOtp: async (i) => verifyCareConsentOtp({ db: opts.db, crypto: await crypto() }, i),
        issueAppointmentManageOtp: async (i) => {
          limits ??= limitsFromConfig();
          return issueAppointmentManageOtp({ db: opts.db, crypto: await crypto(), limits }, i);
        },
        verifyAppointmentManageOtp: async (i) => verifyAppointmentManageOtp({ db: opts.db, crypto: await crypto() }, i),
      },
    });

    await app.register(authRoutes, {
      webhookSecret: () => opts.webhookSecret ?? webhookSecretFromConfig(),
      service: {
        async requestOtp(input) {
          limits ??= limitsFromConfig();
          try {
            const r = await requestOtp({ db: opts.db, crypto: await crypto(), limits, minDurationMs: opts.otpMinDurationMs }, input);
            recordOtpRequest('accepted');
            return r;
          } catch (e) {
            const code = (e as { code?: string }).code;
            recordOtpRequest(code === 'identity.otp_rate_limited' ? 'rate_limited' : code === 'identity.turnstile_required' ? 'turnstile_required' : 'invalid');
            throw e;
          }
        },
        verifyOtp: async (input) => verifyOtpAndSignIn({ db: opts.db, crypto: await crypto(), key: keys()[0] as SigningKey }, input),
        delivery: (id) => deliveryOf(opts.db, id),
        refresh: (token) => refreshSession({ db: opts.db, key: keys()[0] as SigningKey, revoked: revoked() }, token),
        deliveryStatus: (ref, status) => recordDelivery(opts.db, ref, status),
      },
    });
  },
  { name: 'koovela-identity', fastify: '5.x' },
);

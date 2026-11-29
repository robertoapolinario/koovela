import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { trustedActor, type ActorContext } from '@koovela/platform-tenancy';
import type { StaffAuthResult } from '../staff/auth.ts';
import type { AcceptResult } from '../team/invitations.ts';
import type { MemberPatch, TeamView } from '../team/memberships.ts';
import { authResult } from './auth.ts';
import { parseWith, problemHandler } from './problem.ts';
import { auditOf, clientIp } from './audit-context.ts';
import type { IdentityAudit } from '../audit.ts';

/**
 * Rotas da equipe e da Gestão (spec 003, T054): entrada (`/v1/auth/staff/*`, `/v1/auth/passkey/*`),
 * reautenticação e troca de tenant, equipe (`/v1/tenant/team/*`) e aceite de convite. As rotas
 * autenticadas usam o ator do gateway (credencial do gateway); o tenant vem só da credencial.
 */
type StaffSurface = 'tenant_web' | 'pro_app' | 'admin_web';
type Role = 'owner' | 'manager' | 'receptionist' | 'professional';

export interface StaffService {
  login(i: { email: string; password: string; surface: StaffSurface }): Promise<{ mfa_challenge_id: string; methods: string[]; enrollment_required: boolean }>;
  mfa(i: { challengeId: string; method: 'totp' | 'recovery_code'; code: string }): Promise<StaffAuthResult>;
  startTotp(challengeId: string): Promise<{ secret: string; otpauth_uri: string }>;
  confirmTotp(challengeId: string, code: string): Promise<StaffAuthResult>;
  passkeyOptions(i: { purpose: 'register' | 'authenticate'; mfaChallengeId?: string | undefined; surface: StaffSurface }): Promise<{ mfa_challenge_id: string; options: unknown }>;
  passkeyVerify(i: { mfaChallengeId: string; registration?: unknown; authentication?: unknown; name?: string | undefined }): Promise<StaffAuthResult>;
  stepUp(actor: ActorContext, i: { method: 'totp' | 'recovery_code'; code: string }): Promise<StaffAuthResult>;
  switchTenant(actor: ActorContext, tenantId: string): Promise<StaffAuthResult>;
  team(tenantId: string): Promise<TeamView>;
  invite(actor: ActorContext & { tenant_id: string }, i: { email: string; role: Role; branchIds?: string[] | undefined }, audit?: IdentityAudit): Promise<{ invitation_id: string; expires_at: string }>;
  revokeInvitation(tenantId: string, invitationId: string): Promise<void>;
  updateMember(actor: ActorContext & { tenant_id: string }, membershipId: string, patch: MemberPatch, audit?: IdentityAudit): Promise<void>;
  removeMember(actor: ActorContext & { tenant_id: string }, membershipId: string, audit?: IdentityAudit): Promise<void>;
  revokeMemberSessions(tenantId: string, membershipId: string, audit?: IdentityAudit): Promise<void>;
  accept(token: string, i: { displayName?: string | undefined; password?: string | undefined; surface?: 'tenant_web' | 'pro_app' | undefined }): Promise<AcceptResult>;
  /** Correção de 2026-11-29 (T098; REQ-IDN-082): cadastro pela própria pessoa e confirmação do e-mail. */
  signup?(i: { email: string; displayName: string; password: string; ip: string; turnstileToken?: string | undefined }): Promise<void>;
  confirmSignup?(token: string, surface?: 'tenant_web' | 'pro_app' | undefined): Promise<{ mfa_challenge_id: string }>;
}

const uuid = z.uuid();
const surface = z.enum(['tenant_web', 'pro_app', 'admin_web']);
const role = z.enum(['owner', 'manager', 'receptionist', 'professional']);
const grants = z.array(z.enum(['manager.billing.view', 'manager.loyalty.configure', 'manager.care_note.read']));
const b = {
  login: z.strictObject({ email: z.string().max(254), password: z.string().min(1).max(256), surface }),
  mfa: z.strictObject({ mfa_challenge_id: uuid, method: z.enum(['totp', 'recovery_code']), code: z.string().min(6).max(32) }),
  challenge: z.strictObject({ mfa_challenge_id: uuid }),
  confirm: z.strictObject({ mfa_challenge_id: uuid, code: z.string().regex(/^[0-9]{6}$/) }),
  pkOptions: z.strictObject({ purpose: z.enum(['register', 'authenticate']), mfa_challenge_id: uuid.optional(), surface }),
  pkVerify: z.strictObject({ mfa_challenge_id: uuid, registration: z.record(z.string(), z.unknown()).optional(), authentication: z.record(z.string(), z.unknown()).optional(), name: z.string().max(64).optional() }),
  stepUp: z.strictObject({ method: z.enum(['totp', 'recovery_code']), code: z.string().min(6).max(32) }),
  switch: z.strictObject({ tenant_id: uuid }),
  invite: z.strictObject({ email: z.string().max(254), role, branch_ids: z.array(uuid).max(200).optional() }),
  update: z.strictObject({ role: role.optional(), branch_ids: z.array(uuid).max(200).optional(), grants: grants.optional() }),
  signup: z.strictObject({ email: z.string().max(254), display_name: z.string().trim().min(1).max(120), password: z.string().max(128), turnstile_token: z.string().max(2048).optional() }),
  signupConfirm: z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{20,128}$/), surface: z.enum(['tenant_web', 'pro_app']).optional() }),
  accept: z.strictObject({ display_name: z.string().max(120).optional(), password: z.string().max(128).optional(), surface: z.enum(['tenant_web', 'pro_app']).optional() }).optional(),
};

export async function staffRoutes(app: FastifyInstance, opts: { readonly service: StaffService; readonly gatewayToken: () => string | undefined; readonly now?: () => Date }): Promise<void> {
  problemHandler(app);
  const now = () => opts.now?.() ?? new Date();
  const actor = (req: FastifyRequest, kinds: readonly string[] = ['staff', 'platform_admin']) => {
    const a = trustedActor(req.headers, opts.gatewayToken());
    if (!a || !kinds.includes(a.kind)) throw new AppError('identity.token_invalid', 401);
    return a;
  };
  const inTenant = (req: FastifyRequest) => {
    const a = actor(req, ['staff']);
    if (!a.tenant_id) throw new AppError('platform.not_found', 404);
    return a as ActorContext & { tenant_id: string };
  };
  const session = (r: StaffAuthResult) => authResult(r, now(), { tenants: r.tenants, ...(r.recovery_codes ? { recovery_codes: r.recovery_codes } : {}) });
  const noStore = { 'cache-control': 'no-store' };

  app.post('/v1/auth/staff/login', async (req, reply) => {
    const i = parseWith(b.login, req.body, '/body');
    void reply.headers(noStore);
    return opts.service.login(i);
  });
  app.post('/v1/auth/staff/mfa', async (req, reply) => {
    const i = parseWith(b.mfa, req.body, '/body');
    void reply.headers(noStore);
    return session(await opts.service.mfa({ challengeId: i.mfa_challenge_id, method: i.method, code: i.code }));
  });
  app.post('/v1/auth/staff/mfa/totp/enroll', async (req, reply) => {
    const i = parseWith(b.challenge, req.body, '/body');
    void reply.headers(noStore);
    return opts.service.startTotp(i.mfa_challenge_id);
  });
  app.post('/v1/auth/staff/mfa/totp/confirm', async (req, reply) => {
    const i = parseWith(b.confirm, req.body, '/body');
    void reply.headers(noStore);
    return session(await opts.service.confirmTotp(i.mfa_challenge_id, i.code));
  });
  app.post('/v1/auth/passkey/options', async (req, reply) => {
    const i = parseWith(b.pkOptions, req.body, '/body');
    if (i.purpose === 'register' && !i.mfa_challenge_id) throw new AppError('identity.mfa_invalid', 400);
    void reply.headers(noStore);
    return opts.service.passkeyOptions({ purpose: i.purpose, mfaChallengeId: i.mfa_challenge_id, surface: i.surface });
  });
  app.post('/v1/auth/passkey/verify', async (req, reply) => {
    const i = parseWith(b.pkVerify, req.body, '/body');
    void reply.headers(noStore);
    return session(await opts.service.passkeyVerify({ mfaChallengeId: i.mfa_challenge_id, registration: i.registration, authentication: i.authentication, name: i.name }));
  });
  app.post('/v1/auth/step-up', async (req, reply) => {
    const a = actor(req);
    const i = parseWith(b.stepUp, req.body, '/body');
    void reply.headers(noStore);
    return session(await opts.service.stepUp(a, i));
  });
  app.post('/v1/auth/switch-tenant', async (req, reply) => {
    const a = actor(req, ['staff']);
    const i = parseWith(b.switch, req.body, '/body');
    void reply.headers(noStore);
    return session(await opts.service.switchTenant(a, i.tenant_id));
  });

  app.get('/v1/tenant/team', async (req, reply) => {
    void reply.headers(noStore);
    return opts.service.team(inTenant(req).tenant_id);
  });
  app.post('/v1/tenant/team/invitations', async (req, reply) => {
    const a = inTenant(req);
    const i = parseWith(b.invite, req.body, '/body');
    return reply.status(201).send(await opts.service.invite(a, { email: i.email, role: i.role, branchIds: i.branch_ids }, auditOf(req, a, 'owner')));
  });
  app.delete<{ Params: { invitation_id: string } }>('/v1/tenant/team/invitations/:invitation_id', async (req, reply) => {
    await opts.service.revokeInvitation(inTenant(req).tenant_id, req.params.invitation_id);
    return reply.status(204).send();
  });
  app.patch<{ Params: { membership_id: string } }>('/v1/tenant/team/members/:membership_id', async (req) => {
    const a = inTenant(req);
    await opts.service.updateMember(a, req.params.membership_id, parseWith(b.update, req.body, '/body'), auditOf(req, a, 'owner'));
    return { ok: true };
  });
  app.delete<{ Params: { membership_id: string } }>('/v1/tenant/team/members/:membership_id', async (req, reply) => {
    const actor = inTenant(req);
    await opts.service.removeMember(actor, req.params.membership_id, auditOf(req, actor, 'owner'));
    return reply.status(204).send();
  });
  app.delete<{ Params: { membership_id: string } }>('/v1/tenant/team/members/:membership_id/sessions', async (req, reply) => {
    const owner = inTenant(req);
    await opts.service.revokeMemberSessions(owner.tenant_id, req.params.membership_id, auditOf(req, owner, 'owner'));
    return reply.status(204).send();
  });
  app.post('/v1/auth/staff/signup', async (req, reply) => {
    if (!opts.service.signup) throw new AppError('platform.not_found', 404);
    const i = parseWith(b.signup, req.body, '/body');
    await opts.service.signup({ email: i.email, displayName: i.display_name, password: i.password, ip: clientIp(req), turnstileToken: i.turnstile_token });
    return reply.status(202).headers(noStore).send();
  });
  app.post('/v1/auth/staff/signup/confirm', async (req, reply) => {
    if (!opts.service.confirmSignup) throw new AppError('platform.not_found', 404);
    const i = parseWith(b.signupConfirm, req.body, '/body');
    void reply.headers(noStore);
    return opts.service.confirmSignup(i.token, i.surface);
  });
  app.post<{ Params: { token: string } }>('/v1/invitations/:token/accept', async (req, reply) => {
    const i = parseWith(b.accept, req.body ?? undefined, '/body');
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(req.params.token)) throw new AppError('identity.invitation_expired', 410);
    void reply.headers(noStore);
    return opts.service.accept(req.params.token, { displayName: i?.display_name, password: i?.password, surface: i?.surface });
  });
}

import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { parseWith, problemHandler } from './problem.ts';
import type { ConsumerContact } from '../consumer/contact.ts';
import type { StaffContact } from '../team/contacts.ts';
import type { AcceptedInvitations } from '../team/invitations.ts';
import { auditOf } from './audit-context.ts';
import type { IdentityAudit } from '../audit.ts';

/**
 * API interna do `identity` (spec 003, T091): `/v1/internal/identity/*`, só pela rede dos hosts e com
 * a credencial de serviço `IDENTITY_SERVICE_TOKEN`. O gateway não repassa `/v1/internal` da borda.
 */
export interface InternalService {
  preRegister(input: { name: string; phone: string; tenantId: string }): Promise<{ consumer_id: string }>;
  lookupByPhone?(input: { phone: string }): Promise<{ consumer_id: string }>;
  /** Spec 011: contato para o envio de avisos (nome, celular e e-mail confirmado). */
  consumerContact?(consumerId: string, tenantId?: string): Promise<ConsumerContact>;
  /** Primeiro Proprietário de um tenant (CLI `staff create-owner`, perfil SRE; T055). */
  inviteOwner(input: { tenantId: string; email: string }, audit?: IdentityAudit): Promise<{ invitation_id: string; expires_at: string }>;
  /** Primeiro SRE (CLI `staff create-sre`; T066). */
  bootstrapSre(input: { email: string; displayName?: string | undefined }, audit?: IdentityAudit): Promise<{ account_id: string }>;
  /** Spec 004 (T019): publica os registros provisórios (`identity_privileged_action_log`) na trilha. */
  exportProvisionalAudit?(): Promise<{ exported: number }>;
  /** Correção de 2026-11-29 (T100; REQ-IDN-084): Proprietário direto pelo onboarding da 005. */
  grantTenantOwner?(input: { tenantId: string; accountId: string; roles: ('owner' | 'professional')[] }, audit?: IdentityAudit): Promise<{ person_id: string; roles: string[] }>;
  /** Spec 007: resolve display_name por person_id sem PII. */
  resolvePeople?(personIds: readonly string[]): Promise<{ items: { person_id: string; display_name: string }[] }>;
  /** Spec 016: quem da equipe recebe um aviso da filial. */
  staffContacts?(input: { tenantId: string; branchId: string; personId: string | null }): Promise<{ items: StaffContact[] }>;
  /** Spec 020: nome de quem da equipe escreveu, pelo id da conta. */
  staffNames?(input: { tenantId: string; accountIds: readonly string[] }): Promise<{ items: { account_id: string; display_name: string }[] }>;
  /** Spec 007: quem aceitou o convite de colaborador, para o workforce ligar a pessoa ao cadastro. */
  acceptedInvitations?(tenantId: string): Promise<{ items: AcceptedInvitations[] }>;
  /** Spec 007: dispara convite de colaborador pelo workforce. */
  inviteStaff?(input: { tenantId: string; email: string; role: 'professional'; branchIds?: readonly string[] | undefined; invitedBy: string }, audit?: IdentityAudit): Promise<{ invitation_id: string; expires_at: string }>;
  /** Spec 007: remove papel professional ao encerrar vínculo. */
  revokeStaffRole?(input: { tenantId: string; personId: string; role: 'professional'; actorAccountId?: string | undefined }, audit?: IdentityAudit): Promise<{ revoked: boolean }>;
  /** Spec 020: OTP de consentimento no balcão (limites existentes, sem expor celular ou código). */
  issueCareConsentOtp?(input: { consumerId: string; ip: string }): Promise<{ challenge_id: string; phone_masked: string; expires_at: string }>;
  verifyCareConsentOtp?(input: { challengeId: string; consumerId: string; code: string }): Promise<{ verified: boolean }>;
  issueAppointmentManageOtp?(input: { consumerId: string; ip: string }): Promise<{ challenge_id: string; phone_masked: string; expires_at: string }>;
  verifyAppointmentManageOtp?(input: { challengeId: string; consumerId: string; code: string }): Promise<{ verified: boolean }>;
}

const sreBody = z.strictObject({ email: z.string().max(254), display_name: z.string().max(120).optional() });
const ownerBody = z.strictObject({ tenant_id: z.uuid(), email: z.string().max(254) });
const tenantOwnerBody = z.strictObject({ tenant_id: z.uuid(), account_id: z.uuid(), roles: z.array(z.enum(['owner', 'professional'])).min(1).max(2) });
const peopleResolveBody = z.strictObject({ person_ids: z.array(z.uuid()).min(1).max(200) });
const staffContactsBody = z.strictObject({ tenant_id: z.uuid(), branch_id: z.uuid(), person_id: z.uuid().nullish() });
const staffNamesBody = z.strictObject({ tenant_id: z.uuid(), account_ids: z.array(z.uuid()).min(1).max(100) });
const acceptedInvitationsBody = z.strictObject({ tenant_id: z.uuid() });
const staffInviteBody = z.strictObject({ tenant_id: z.uuid(), email: z.string().max(254), role: z.literal('professional'), branch_ids: z.array(z.uuid()).optional(), invited_by: z.uuid() });
const staffRevokeBody = z.strictObject({ tenant_id: z.uuid(), person_id: z.uuid(), role: z.literal('professional'), actor_account_id: z.uuid().optional() });
const careOtpIssueBody = z.strictObject({ consumer_id: z.uuid(), ip: z.string().min(1).max(64) });
const careOtpVerifyBody = z.strictObject({ challenge_id: z.uuid(), consumer_id: z.uuid(), code: z.string().regex(/^\d{6}$/) });
const body = z.strictObject({ name: z.string().trim().min(1).max(80), phone: z.string().min(8).max(20), tenant_id: z.uuid() });
const lookupPhoneBody = z.strictObject({ phone: z.string().min(8).max(20) });

const contactBody = z.strictObject({ consumer_id: z.uuid(), tenant_id: z.uuid().optional() });

export async function internalRoutes(app: FastifyInstance, opts: { readonly service: InternalService; readonly token: () => string | undefined }): Promise<void> {
  problemHandler(app);
  app.addHook('onRequest', async (req) => {
    const h = req.headers.authorization;
    const got = typeof h === 'string' && h.startsWith('Bearer ') ? Buffer.from(h.slice(7)) : undefined;
    const t = opts.token();
    const want = t ? Buffer.from(t) : undefined;
    if (!got || !want || got.length !== want.length || !timingSafeEqual(got, want)) throw new AppError('platform.unauthorized', 401);
  });
  app.post('/v1/internal/identity/consumers/pre-register', async (req) => {
    const b = parseWith(body, req.body, '/body');
    return opts.service.preRegister({ name: b.name, phone: b.phone, tenantId: b.tenant_id });
  });
  app.post('/v1/internal/identity/consumers/lookup-by-phone', async (req) => {
    if (!opts.service.lookupByPhone) throw new AppError('platform.not_found', 404);
    const b = parseWith(lookupPhoneBody, req.body, '/body');
    return opts.service.lookupByPhone({ phone: b.phone });
  });
  app.post('/v1/internal/identity/consumers/contact', async (req) => {
    if (!opts.service.consumerContact) throw new AppError('platform.not_found', 404);
    const b = parseWith(contactBody, req.body, '/body');
    return opts.service.consumerContact(b.consumer_id, b.tenant_id);
  });
  app.post('/v1/internal/identity/platform-admins', async (req, reply) => {
    const b = parseWith(sreBody, req.body, '/body');
    return reply.status(201).send(await opts.service.bootstrapSre({ email: b.email, displayName: b.display_name }, auditOf(req, null, 'system')));
  });
  app.post('/v1/internal/identity/audit/export-provisional', async () => {
    if (!opts.service.exportProvisionalAudit) throw new AppError('platform.not_found', 404);
    return opts.service.exportProvisionalAudit();
  });
  app.post('/v1/internal/identity/tenant-owners', async (req) => {
    if (!opts.service.grantTenantOwner) throw new AppError('platform.not_found', 404);
    const b = parseWith(tenantOwnerBody, req.body, '/body');
    return opts.service.grantTenantOwner({ tenantId: b.tenant_id, accountId: b.account_id, roles: b.roles }, { ...auditOf(req, null, 'system'), tenantId: b.tenant_id });
  });
  app.post('/v1/internal/identity/owners', async (req, reply) => {
    const b = parseWith(ownerBody, req.body, '/body');
    return reply.status(201).send(await opts.service.inviteOwner({ tenantId: b.tenant_id, email: b.email }, { ...auditOf(req, null, 'system'), tenantId: b.tenant_id }));
  });
  app.post('/v1/internal/identity/people/resolve', async (req) => {
    if (!opts.service.resolvePeople) throw new AppError('platform.not_found', 404);
    const b = parseWith(peopleResolveBody, req.body, '/body');
    return opts.service.resolvePeople(b.person_ids);
  });
  app.post('/v1/internal/identity/staff/contacts', async (req) => {
    if (!opts.service.staffContacts) throw new AppError('platform.not_found', 404);
    const b = parseWith(staffContactsBody, req.body, '/body');
    return opts.service.staffContacts({ tenantId: b.tenant_id, branchId: b.branch_id, personId: b.person_id ?? null });
  });
  app.post('/v1/internal/identity/staff/names', async (req) => {
    if (!opts.service.staffNames) throw new AppError('platform.not_found', 404);
    const b = parseWith(staffNamesBody, req.body, '/body');
    return opts.service.staffNames({ tenantId: b.tenant_id, accountIds: b.account_ids });
  });
  app.post('/v1/internal/identity/staff/accepted-invitations', async (req) => {
    if (!opts.service.acceptedInvitations) throw new AppError('platform.not_found', 404);
    return opts.service.acceptedInvitations(parseWith(acceptedInvitationsBody, req.body, '/body').tenant_id);
  });
  app.post('/v1/internal/identity/staff/invite', async (req, reply) => {
    if (!opts.service.inviteStaff) throw new AppError('platform.not_found', 404);
    const b = parseWith(staffInviteBody, req.body, '/body');
    return reply.status(201).send(
      await opts.service.inviteStaff(
        { tenantId: b.tenant_id, email: b.email, role: b.role, branchIds: b.branch_ids, invitedBy: b.invited_by },
        { ...auditOf(req, null, 'system'), tenantId: b.tenant_id },
      ),
    );
  });
  app.post('/v1/internal/identity/staff/revoke-role', async (req) => {
    if (!opts.service.revokeStaffRole) throw new AppError('platform.not_found', 404);
    const b = parseWith(staffRevokeBody, req.body, '/body');
    return opts.service.revokeStaffRole(
      { tenantId: b.tenant_id, personId: b.person_id, role: b.role, actorAccountId: b.actor_account_id },
      { ...auditOf(req, null, 'system'), tenantId: b.tenant_id },
    );
  });
  app.post('/v1/internal/identity/care-consent/otp', async (req, reply) => {
    if (!opts.service.issueCareConsentOtp) throw new AppError('platform.not_found', 404);
    const b = parseWith(careOtpIssueBody, req.body, '/body');
    return reply.status(201).send(await opts.service.issueCareConsentOtp({ consumerId: b.consumer_id, ip: b.ip }));
  });
  app.post('/v1/internal/identity/care-consent/otp/verify', async (req) => {
    if (!opts.service.verifyCareConsentOtp) throw new AppError('platform.not_found', 404);
    const b = parseWith(careOtpVerifyBody, req.body, '/body');
    return opts.service.verifyCareConsentOtp({ challengeId: b.challenge_id, consumerId: b.consumer_id, code: b.code });
  });
  app.post('/v1/internal/identity/appointment-manage/otp', async (req, reply) => {
    if (!opts.service.issueAppointmentManageOtp) throw new AppError('platform.not_found', 404);
    const b = parseWith(careOtpIssueBody, req.body, '/body');
    return reply.status(201).send(await opts.service.issueAppointmentManageOtp({ consumerId: b.consumer_id, ip: b.ip }));
  });
  app.post('/v1/internal/identity/appointment-manage/otp/verify', async (req) => {
    if (!opts.service.verifyAppointmentManageOtp) throw new AppError('platform.not_found', 404);
    const b = parseWith(careOtpVerifyBody, req.body, '/body');
    return opts.service.verifyAppointmentManageOtp({ challengeId: b.challenge_id, consumerId: b.consumer_id, code: b.code });
  });
}

import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { parseWith, problemHandler } from './problem.ts';
import { auditOf } from './audit-context.ts';
import type { IdentityAudit } from '../audit.ts';

/**
 * API interna do `identity` (spec 003, T091): `/v1/internal/identity/*`, só pela rede dos hosts e com
 * a credencial de serviço `IDENTITY_SERVICE_TOKEN`. O gateway não repassa `/v1/internal` da borda.
 */
export interface InternalService {
  preRegister(input: { name: string; phone: string; tenantId: string }): Promise<{ consumer_id: string }>;
  /** Primeiro Proprietário de um tenant (CLI `staff create-owner`, perfil SRE; T055). */
  inviteOwner(input: { tenantId: string; email: string }, audit?: IdentityAudit): Promise<{ invitation_id: string; expires_at: string }>;
  /** Primeiro SRE (CLI `staff create-sre`; T066). */
  bootstrapSre(input: { email: string; displayName?: string | undefined }, audit?: IdentityAudit): Promise<{ account_id: string }>;
  /** Spec 004 (T019): publica os registros provisórios (`identity_privileged_action_log`) na trilha. */
  exportProvisionalAudit?(): Promise<{ exported: number }>;
}

const sreBody = z.strictObject({ email: z.string().max(254), display_name: z.string().max(120).optional() });
const ownerBody = z.strictObject({ tenant_id: z.uuid(), email: z.string().max(254) });
const body = z.strictObject({ name: z.string().trim().min(1).max(80), phone: z.string().min(8).max(20), tenant_id: z.uuid() });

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
  app.post('/v1/internal/identity/platform-admins', async (req, reply) => {
    const b = parseWith(sreBody, req.body, '/body');
    return reply.status(201).send(await opts.service.bootstrapSre({ email: b.email, displayName: b.display_name }, auditOf(req, null, 'system')));
  });
  app.post('/v1/internal/identity/audit/export-provisional', async () => {
    if (!opts.service.exportProvisionalAudit) throw new AppError('platform.not_found', 404);
    return opts.service.exportProvisionalAudit();
  });
  app.post('/v1/internal/identity/owners', async (req, reply) => {
    const b = parseWith(ownerBody, req.body, '/body');
    return reply.status(201).send(await opts.service.inviteOwner({ tenantId: b.tenant_id, email: b.email }, { ...auditOf(req, null, 'system'), tenantId: b.tenant_id }));
  });
}

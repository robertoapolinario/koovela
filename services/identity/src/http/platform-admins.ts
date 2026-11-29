import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { trustedActor } from '@koovela/platform-tenancy';
import type { AdminProfile } from '../db.ts';
import type { AdminView } from '../platform-admins/admins.ts';
import { parseWith, problemHandler } from './problem.ts';
import { auditOf } from './audit-context.ts';
import type { IdentityAudit } from '../audit.ts';

/**
 * Contas da Gestão (spec 003, T066): `/v1/admin/platform-admins*` (só o SRE, pela matriz e de novo
 * no domínio), `GET /v1/admin/me` (perfil da conta, para o menu do back-office) e a ativação pública
 * `POST /v1/auth/staff/activate` (senha e cadastro do segundo fator).
 */
export interface AdminsService {
  list(): Promise<AdminView[]>;
  create(actorAccountId: string, i: { email: string; displayName?: string | undefined; profile: AdminProfile; supportLevel?: 'n1' | 'n2' | undefined }, audit?: IdentityAudit): Promise<{ account_id: string }>;
  deactivate(actorAccountId: string, accountId: string, audit?: IdentityAudit): Promise<void>;
  me(accountId: string): Promise<AdminView | undefined>;
  activate(token: string, password: string): Promise<{ mfa_challenge_id: string }>;
  resetMfa(actorAccountId: string, accountId: string, audit?: IdentityAudit): Promise<void>;
}

const profile = z.enum(['support', 'finance_ops', 'growth', 'sre']);
const createBody = z.strictObject({ email: z.string().max(254), display_name: z.string().max(120).optional(), profile, support_level: z.enum(['n1', 'n2']).optional() });
const resetBody = z.strictObject({ justification: z.string().trim().min(20).max(500) });
const activateBody = z.strictObject({ token: z.string().min(20).max(128), password: z.string().max(128) });

export async function platformAdminRoutes(app: FastifyInstance, opts: { readonly service: AdminsService; readonly gatewayToken: () => string | undefined }): Promise<void> {
  problemHandler(app);
  const admin = (req: FastifyRequest) => {
    const a = trustedActor(req.headers, opts.gatewayToken());
    if (!a || a.kind !== 'platform_admin') throw new AppError('identity.token_invalid', 401);
    return a;
  };
  app.get('/v1/admin/platform-admins', async (req, reply) => {
    admin(req);
    void reply.header('cache-control', 'no-store');
    return { accounts: await opts.service.list() };
  });
  app.post('/v1/admin/platform-admins', async (req, reply) => {
    const a = admin(req);
    const b = parseWith(createBody, req.body, '/body');
    return reply.status(201).send(await opts.service.create(a.subject_id, { email: b.email, displayName: b.display_name, profile: b.profile, supportLevel: b.support_level }, auditOf(req, a, 'sre')));
  });
  app.post<{ Params: { account_id: string } }>('/v1/admin/platform-admins/:account_id/deactivate', async (req, reply) => {
    const a = admin(req);
    await opts.service.deactivate(a.subject_id, req.params.account_id, auditOf(req, a, 'sre'));
    return reply.status(204).send();
  });
  // Recuperação do segundo fator pelo suporte (T087; REQ-IDN-027). A justificativa vai ao registro privilegiado.
  app.post<{ Params: { account_id: string } }>('/v1/admin/staff/:account_id/mfa-reset', async (req, reply) => {
    const a = admin(req);
    const b = parseWith(resetBody, req.body, '/body');
    await opts.service.resetMfa(a.subject_id, req.params.account_id, auditOf(req, a, 'support', { justification: b.justification }));
    return reply.status(204).send();
  });
  app.get('/v1/admin/me', async (req, reply) => {
    const a = admin(req);
    const me = await opts.service.me(a.subject_id);
    if (!me) throw new AppError('identity.token_invalid', 401);
    void reply.header('cache-control', 'no-store');
    return me;
  });
  app.post('/v1/auth/staff/activate', async (req, reply) => {
    const b = parseWith(activateBody, req.body, '/body');
    void reply.header('cache-control', 'no-store');
    return opts.service.activate(b.token, b.password);
  });
}

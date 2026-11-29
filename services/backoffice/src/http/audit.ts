import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import { trustedActor, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';
import type { AuditFilters, AuditPage, QueryView, SearchOutcome, Viewer, ViewerProfile } from '../audit/search.ts';
import { parseWith, problemHandler } from './problem.ts';

/**
 * Rotas da trilha (spec 004, T047; contrato backoffice-audit-flags.openapi.yaml): `/v1/admin/audit/*`
 * (G10, perfis da Gestão) e `/v1/tenant/audit/records` (Proprietário, REQ-AUD-027). O ator, os papéis e
 * o tenant vêm só do gateway (credencial de serviço); o tenant do Proprietário é sempre o da credencial.
 */
export interface AuditService {
  search(v: Viewer, f: AuditFilters, cursor?: string): Promise<SearchOutcome>;
  queries(v: Viewer): Promise<QueryView[]>;
  queryPage(v: Viewer, id: string, cursor?: string): Promise<AuditPage>;
  requestExport(v: Viewer, f: AuditFilters, justification: string): Promise<QueryView>;
  download(v: Viewer, id: string): Promise<{ csv: string; proof: unknown }>;
  seals(from?: string, to?: string): Promise<unknown[]>;
  grantDpo(v: Viewer, i: { accountId: string; hours: number; justification: string }): Promise<{ grant_id: string; expires_at: string }>;
}

const uuid = z.uuid();
const category = z.enum(['management', 'financial', 'support', 'tenant_admin', 'audit_access']);
const adminQuery = z.strictObject({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  tenant_id: uuid.optional(),
  actor_id: uuid.optional(),
  actor_profile: z.string().max(16).optional(),
  action: z.string().max(96).optional(),
  category: category.optional(),
  target_id: z.string().max(64).optional(),
  support_session_id: uuid.optional(),
  result: z.enum(['allowed', 'denied']).optional(),
  correlation_id: uuid.optional(),
  cursor: z.string().max(20).optional(),
});
const tenantQuery = z.strictObject({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  actor_id: uuid.optional(),
  action: z.string().max(96).optional(),
  branch_id: uuid.optional(),
  support_only: z.enum(['true', 'false']).optional(),
  cursor: z.string().max(20).optional(),
});
const exportBody = z.strictObject({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }), filters: adminQuery.omit({ from: true, to: true, cursor: true }).optional(), justification: z.string().min(10).max(500) });
const dpoBody = z.strictObject({ account_id: uuid, hours: z.number().int().min(1).max(72), justification: z.string().min(10).max(500) });
const PROFILES: readonly ViewerProfile[] = ['sre', 'finance_ops', 'support', 'growth'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function auditRoutes(app: FastifyInstance, opts: { readonly service: AuditService; readonly gatewayToken: () => string | undefined }): Promise<void> {
  problemHandler(app);
  const meta = (req: FastifyRequest) => {
    const requestId = UUID.test(req.id) ? req.id : newId();
    const corr = req.headers[CORRELATION_HEADER];
    const ip = req.headers['x-koovela-client-ip'];
    return { requestId, correlationId: typeof corr === 'string' && UUID.test(corr) ? corr : requestId, ip: typeof ip === 'string' ? ip.slice(0, 45) : req.ip };
  };
  const admin = (req: FastifyRequest): Viewer => {
    const a = trustedActor(req.headers, opts.gatewayToken());
    if (!a || a.kind !== 'platform_admin') throw new AppError('identity.token_invalid', 401);
    const roles = trustedRoles(req.headers, opts.gatewayToken());
    const profile = PROFILES.find((p) => roles.includes(p));
    if (!profile) throw new AppError('authz.forbidden', 403);
    return { accountId: a.subject_id, profile, ...meta(req) };
  };
  const owner = (req: FastifyRequest): Viewer => {
    const a = trustedActor(req.headers, opts.gatewayToken());
    if (!a || a.kind !== 'staff') throw new AppError('identity.token_invalid', 401);
    const tenantId = trustedTenant(req.headers, opts.gatewayToken()) ?? a.tenant_id;
    if (!tenantId || !trustedRoles(req.headers, opts.gatewayToken()).includes('owner')) throw new AppError('authz.forbidden', 403);
    return { accountId: a.subject_id, profile: 'owner', tenantId, ...meta(req) };
  };
  const filtersOf = (q: z.infer<typeof adminQuery>): AuditFilters => {
    const { cursor: _c, ...f } = q;
    return f;
  };

  app.get('/v1/admin/audit/records', async (req, reply) => {
    const v = admin(req);
    const q = parseWith(adminQuery, req.query, '/query');
    const out = await opts.service.search(v, filtersOf(q), q.cursor);
    void reply.header('cache-control', 'no-store');
    return out.kind === 'page' ? out.page : reply.status(202).send(out.query);
  });
  app.get('/v1/admin/audit/queries', async (req, reply) => {
    void reply.header('cache-control', 'no-store');
    return { items: await opts.service.queries(admin(req)) };
  });
  app.get<{ Params: { query_id: string }; Querystring: { cursor?: string } }>('/v1/admin/audit/queries/:query_id', async (req) => {
    const id = parseWith(uuid, req.params.query_id, '/path/query_id');
    return opts.service.queryPage(admin(req), id, typeof req.query.cursor === 'string' ? req.query.cursor : undefined);
  });
  app.post('/v1/admin/audit/exports', async (req, reply) => {
    const v = admin(req);
    const b = parseWith(exportBody, req.body, '/body');
    return reply.status(202).send(await opts.service.requestExport(v, { from: b.from, to: b.to, ...(b.filters ?? {}) }, b.justification));
  });
  app.get<{ Params: { query_id: string } }>('/v1/admin/audit/exports/:query_id/download', async (req, reply) => {
    const id = parseWith(uuid, req.params.query_id, '/path/query_id');
    void reply.header('cache-control', 'no-store');
    return opts.service.download(admin(req), id);
  });
  app.get<{ Querystring: { from?: string; to?: string } }>('/v1/admin/audit/seals', async (req) => {
    if (admin(req).profile !== 'sre') throw new AppError('authz.forbidden', 403);
    return { items: await opts.service.seals(req.query.from, req.query.to) };
  });
  app.post('/v1/admin/audit/dpo-access', async (req, reply) => {
    const v = admin(req);
    const b = parseWith(dpoBody, req.body, '/body');
    return reply.status(201).send(await opts.service.grantDpo(v, { accountId: b.account_id, hours: b.hours, justification: b.justification }));
  });
  app.get('/v1/tenant/audit/records', async (req, reply) => {
    const v = owner(req);
    const q = parseWith(tenantQuery, req.query, '/query');
    const out = await opts.service.search(v, { from: q.from, to: q.to, actor_id: q.actor_id, action: q.action, branch_id: q.branch_id, support_only: q.support_only === 'true' }, q.cursor);
    void reply.header('cache-control', 'no-store');
    if (out.kind !== 'page') throw new AppError('audit.range_invalid', 400);
    return out.page;
  });
}

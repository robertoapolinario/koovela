import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { trustedActor, type ActorContext } from '@koovela/platform-tenancy';
import type { SupportSessionView } from '../support-sessions/sessions.ts';
import { authResult } from './auth.ts';
import type { IssuedSession } from '../sessions/issue.ts';
import { parseWith, problemHandler } from './problem.ts';
import { auditOf } from './audit-context.ts';
import type { IdentityAudit } from '../audit.ts';

/**
 * Sessão de suporte (spec 003, T074): `/v1/admin/support-sessions*` (Suporte e SRE) e
 * `/v1/tenant/support-sessions*` (faixa de aviso para a equipe; lista e encerramento pelo
 * Proprietário). O tenant vem só da credencial (gateway).
 */
export interface SupportService {
  open(agentAccountId: string, i: { tenantId: string; justification: string; ticketRef?: string | undefined; durationMinutes?: number | undefined; scope?: 'read' | 'read_write' | undefined }, audit?: IdentityAudit): Promise<IssuedSession & { support_session_id: string; expires_at: string; read_only: boolean }>;
  listOwn(agentAccountId: string): Promise<SupportSessionView[]>;
  endByAgent(agentAccountId: string, id: string, audit?: IdentityAudit): Promise<void>;
  listForTenant(tenantId: string): Promise<SupportSessionView[]>;
  active(tenantId: string): Promise<SupportSessionView | null>;
  endByTenant(tenantId: string, id: string, audit?: IdentityAudit): Promise<void>;
}

const openBody = z.strictObject({ tenant_id: z.uuid(), justification: z.string().max(500), ticket_ref: z.string().max(64).optional(), duration_minutes: z.number().int().min(5).max(60).optional(), scope: z.enum(['read', 'read_write']).optional() });

export async function supportRoutes(app: FastifyInstance, opts: { readonly service: SupportService; readonly gatewayToken: () => string | undefined; readonly now?: () => Date }): Promise<void> {
  problemHandler(app);
  const actorOf = (req: FastifyRequest, kinds: readonly string[]) => {
    const a = trustedActor(req.headers, opts.gatewayToken());
    if (!a || !kinds.includes(a.kind)) throw new AppError('identity.token_invalid', 401);
    return a;
  };
  const tenantOf = (a: ActorContext) => {
    if (!a.tenant_id) throw new AppError('platform.not_found', 404);
    return a.tenant_id;
  };

  app.post('/v1/admin/support-sessions', async (req, reply) => {
    const a = actorOf(req, ['platform_admin']);
    const b = parseWith(openBody, req.body, '/body');
    const s = await opts.service.open(a.subject_id, { tenantId: b.tenant_id, justification: b.justification, ticketRef: b.ticket_ref, durationMinutes: b.duration_minutes, scope: b.scope }, { ...auditOf(req, a, 'support', { justification: b.justification }), tenantId: b.tenant_id });
    void reply.header('cache-control', 'no-store');
    return reply.status(201).send(authResult(s, opts.now?.() ?? new Date(), { support_session_id: s.support_session_id, expires_at: s.expires_at, read_only: s.read_only }));
  });
  app.get('/v1/admin/support-sessions', async (req) => ({ sessions: await opts.service.listOwn(actorOf(req, ['platform_admin']).subject_id) }));
  app.post<{ Params: { id: string } }>('/v1/admin/support-sessions/:id/end', async (req, reply) => {
    const agent = actorOf(req, ['platform_admin']);
    await opts.service.endByAgent(agent.subject_id, req.params.id, auditOf(req, agent, 'support'));
    return reply.status(204).send();
  });

  app.get('/v1/tenant/support-sessions', async (req) => ({ sessions: await opts.service.listForTenant(tenantOf(actorOf(req, ['staff']))) }));
  app.get('/v1/tenant/support-sessions/active', async (req, reply) => {
    void reply.header('cache-control', 'no-store');
    return { session: await opts.service.active(tenantOf(actorOf(req, ['staff']))) };
  });
  app.post<{ Params: { id: string } }>('/v1/tenant/support-sessions/:id/end', async (req, reply) => {
    const owner = actorOf(req, ['staff']);
    await opts.service.endByTenant(tenantOf(owner), req.params.id, auditOf(req, owner, 'owner'));
    return reply.status(204).send();
  });
}

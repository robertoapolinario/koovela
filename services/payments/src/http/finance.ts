import { randomUUID, timingSafeEqual } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import {
  TENANT_HEADER,
  trustedActor,
  trustedBranchScope,
  trustedRoles,
  trustedTenant,
} from '@koovela/platform-tenancy';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { SchedulingPort } from '../clients/scheduling.ts';
import { monthlyMetrics } from '../finance/metrics.ts';
import { financeSummary, financeSummaryXlsx } from '../finance/summary.ts';
import { closeReconciliationIssue, listReconciliationIssues } from '../reconciliation/issues.ts';

export interface FinanceRouteOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: (tenantId: string) => Kysely<any>;
  readonly gatewayToken: () => string | undefined;
  readonly serviceToken: () => string | undefined;
  /** Agenda (009) para contar os atendimentos concluídos e pagos nas métricas mensais. */
  readonly scheduling?: Pick<SchedulingPort, 'getAppointmentStates'> | undefined;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PERIOD_DAYS = 366;

const summaryQuery = z
  .object({
    from: z.string().regex(DATE),
    to: z.string().regex(DATE),
    branch_id: z.uuid().optional(),
    format: z.enum(['json', 'xlsx']).optional(),
  })
  .refine((q) => q.from <= q.to, { path: ['to'] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 < MAX_PERIOD_DAYS, {
    path: ['to'],
  });

const metricsQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });
const adminTenantQuery = z.object({
  tenant_id: z.uuid(),
  state: z.enum(['open', 'closed']).optional(),
});
const issueParams = z.object({ issue_id: z.string().min(1).max(36) });
const closeBody = z.strictObject({ justification: z.string().trim().min(10).max(2000) });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new AppError('platform.validation_failed', 422);
  return r.data;
}

function tokensEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function requireService(req: FastifyRequest, expected: string | undefined): void {
  const raw = req.headers.authorization;
  const token = typeof raw === 'string' && raw.startsWith('Bearer ') ? raw.slice(7) : '';
  if (!expected || !token || !tokensEqual(token, expected))
    throw new AppError('platform.unauthorized', 401);
}

/** Centavos em bigint saem como inteiro no JSON (o contrato usa `integer`). */
function plain(value: unknown): unknown {
  if (typeof value === 'bigint') return Number(value);
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  return value;
}

function requireFinanceOps(req: FastifyRequest, gatewayToken: string | undefined) {
  const actor = trustedActor(req.headers, gatewayToken);
  if (!actor) throw new AppError('platform.unauthorized', 401);
  const roles = trustedRoles(req.headers, gatewayToken);
  const support =
    actor.kind === 'support' || Boolean(actor.support_session_id) || roles.includes('support');
  if (support || actor.kind !== 'platform_admin' || !roles.includes('finance_ops'))
    throw new AppError('authz.forbidden', 403);
  return actor;
}

/**
 * Financeiro do estabelecimento e conciliação (spec 012, US7):
 * - `financeSummary` (P21): Proprietário vê todas as filiais; Gerente, só as do próprio escopo (REQ-PAG-071).
 * - `monthlyMetrics`: rota interna para 018, 019 e 023 (REQ-PAG-073).
 * - `listReconciliationIssues` e `closeReconciliationIssue`: fila do back-office, só Financeiro/Ops; fechar
 *   exige justificativa e fica na auditoria (REQ-PAG-072).
 */
export function registerFinanceRoutes(app: FastifyInstance, opts: FinanceRouteOptions): void {
  app.get('/v1/tenant/finance/summary', async (req, reply) => {
    const gw = opts.gatewayToken();
    const actor = trustedActor(req.headers, gw);
    const tenantId = trustedTenant(req.headers, gw);
    if (!actor || !tenantId || actor.tenant_id !== tenantId)
      throw new AppError('platform.unauthorized', 401);
    const roles = trustedRoles(req.headers, gw);
    if (!roles.includes('owner') && !roles.includes('manager'))
      throw new AppError('authz.forbidden', 403);
    const q = parse(summaryQuery, req.query);

    // Proprietário: todas as filiais. Gerente: só o próprio escopo; sem escopo, nada (REQ-PAG-071).
    const scope = roles.includes('owner') ? null : (trustedBranchScope(req.headers, gw) ?? []);
    if (q.branch_id && scope !== null && !scope.includes(q.branch_id))
      throw new AppError('authz.forbidden', 403);
    const branchIds = q.branch_id ? [q.branch_id] : scope;

    const summary = await financeSummary(opts.tenantDb(tenantId), {
      from: q.from,
      to: q.to,
      branchIds,
    });
    if (q.format === 'xlsx') {
      const file = await financeSummaryXlsx(summary);
      return reply
        .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('content-disposition', `attachment; filename="financeiro-${q.from}-a-${q.to}.xlsx"`)
        .send(file);
    }
    return reply.send(plain(summary));
  });

  app.get('/v1/internal/payments/metrics', async (req, reply) => {
    requireService(req, opts.serviceToken());
    const tenantId = parse(z.uuid(), req.headers[TENANT_HEADER]);
    const q = parse(metricsQuery, req.query);
    return reply.send(
      plain(
        await monthlyMetrics(opts.tenantDb(tenantId), q.month, {
          tenantId,
          scheduling: opts.scheduling,
        }),
      ),
    );
  });

  app.get('/v1/admin/payments/reconciliation/issues', async (req, reply) => {
    requireFinanceOps(req, opts.gatewayToken());
    const q = parse(adminTenantQuery, req.query);
    const items = await listReconciliationIssues(opts.tenantDb(q.tenant_id), { state: q.state });
    return reply.send(plain({ items }));
  });

  app.post('/v1/admin/payments/reconciliation/issues/:issue_id/close', async (req, reply) => {
    const actor = requireFinanceOps(req, opts.gatewayToken());
    const q = parse(adminTenantQuery, req.query);
    const p = parse(issueParams, req.params);
    const body = parse(closeBody, req.body);
    const requestId =
      typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : randomUUID();
    const correlationId =
      typeof req.headers['x-correlation-id'] === 'string'
        ? req.headers['x-correlation-id']
        : requestId;
    const view = await closeReconciliationIssue(opts.tenantDb(q.tenant_id), {
      tenantId: q.tenant_id,
      issueId: p.issue_id,
      justification: body.justification,
      actorId: actor.subject_id,
      ip: req.ip,
      requestId,
      correlationId,
    });
    return reply.send(plain(view));
  });
}

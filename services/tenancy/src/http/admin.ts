import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { assertTenantId, trustedActor } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import type { FailureView, ListQuery, MigrationRunView, OpsActionAccepted, OpsActionCommand } from '../admin/service.ts';
import { TENANT_STATES } from '../db.ts';
import type { TenantView } from '../views.ts';
import { problemHandler, requireBearer, validationError } from './problem.ts';

/**
 * API de operação da tela G03 (spec 002, T071; research R12; REQ-TEN-050..052):
 * `/v1/admin/tenancy/*` no `core`, alcançada só pelo gateway. O gateway valida o JWT do Cloudflare
 * Access do grupo SRE (`services/gateway/src/plugins/cf-access.ts`) e repassa com a credencial de
 * serviço, o operador (`X-Koovela-Operator` = `sub` do Access, id técnico) e o IP do cliente
 * (`X-Koovela-Client-Ip`). Sem operador, 403: toda ação tem ator.
 */
export interface AdminService {
  listTenants(q: ListQuery): Promise<{ items: TenantView[]; next_cursor: string | null }>;
  listRuns(): Promise<MigrationRunView[]>;
  listFailures(runId: string): Promise<FailureView[]>;
  runAction(cmd: OpsActionCommand): Promise<OpsActionAccepted>;
}

export interface AdminRoutesOptions {
  readonly service: AdminService;
  readonly token: string | undefined;
  /**
   * Spec 003 (T068): com a credencial do gateway configurada, exige também o ator da Gestão que o
   * gateway autorizou pela matriz (defesa em profundidade além do Cloudflare Access).
   */
  readonly gatewayToken?: () => string | undefined;
}

const uuidv7 = z.string().refine((s) => {
  try {
    assertTenantId(s);
    return true;
  } catch {
    return false;
  }
}, 'UUIDv7 esperado');
const uuid = z.uuid();
const operator = z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,63}$/i).refine((s) => !s.includes('@'));
const listQuery = z.strictObject({
  state: z.enum(TENANT_STATES).optional(),
  domain: z.string().regex(/^[a-z]+$/).optional(),
  version_below: z.coerce.number().int().min(1).optional(),
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const actionBody = z.strictObject({
  action: z.enum(['provision', 'reprocess', 'rollback', 'suspend', 'reactivate', 'archive']),
  tenant_id: uuidv7.optional(),
  run_id: uuid.optional(),
  justification: z.string().min(10).max(500),
});
const idempotencyKey = z.string().min(1).max(128);

const parse = <T>(schema: z.ZodType<T>, value: unknown, pointer: string): T => {
  const r = schema.safeParse(value);
  if (!r.success) throw validationError(r.error, pointer);
  return r.data;
};

function operatorOf(req: FastifyRequest): string {
  const h = req.headers['x-koovela-operator'];
  if (h === undefined) throw new AppError('tenancy.operator_required', 403);
  return parse(operator, h, '/headers/x-koovela-operator');
}

const ipOf = (req: FastifyRequest) => {
  const h = req.headers['x-koovela-client-ip'];
  return typeof h === 'string' && h.length > 0 && h.length <= 45 ? h : req.ip;
};

export async function adminRoutes(app: FastifyInstance, opts: AdminRoutesOptions): Promise<void> {
  problemHandler(app);
  app.addHook('onRequest', async (req) => {
    requireBearer(req, opts.token);
    operatorOf(req);
    const gw = opts.gatewayToken?.();
    if (gw) {
      const actor = trustedActor(req.headers, gw);
      if (!actor || actor.kind !== 'platform_admin') throw new AppError('authz.forbidden', 403);
    }
  });

  app.get('/v1/admin/tenancy/tenants', async (req) => {
    const q = parse(listQuery, req.query, '/query');
    if ((q.domain === undefined) !== (q.version_below === undefined)) {
      throw new AppError('platform.validation_failed', 400, { errors: [{ pointer: q.domain === undefined ? '/query/domain' : '/query/version_below', code: 'required' }] });
    }
    return opts.service.listTenants({ state: q.state, domain: q.domain, versionBelow: q.version_below, cursor: q.cursor, limit: q.limit });
  });

  app.get('/v1/admin/tenancy/migration-runs', async () => ({ items: await opts.service.listRuns() }));

  app.get<{ Params: { run_id: string } }>('/v1/admin/tenancy/migration-runs/:run_id/failures', async (req) => ({
    items: await opts.service.listFailures(parse(uuid, req.params.run_id, '/path/run_id')),
  }));

  app.post('/v1/admin/tenancy/actions', async (req, reply) => {
    const key = parse(idempotencyKey, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parse(actionBody, req.body, '/body');
    const result = await opts.service.runAction({
      action: body.action,
      tenantId: body.tenant_id,
      runId: body.run_id,
      justification: body.justification,
      idempotencyKey: key,
      actor: { type: 'sre', id: operatorOf(req) },
      ip: ipOf(req),
      requestId: req.id,
      correlationId: currentContext()?.correlation_id ?? newId(),
    });
    return reply.status(202).send(result);
  });
}

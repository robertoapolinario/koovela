import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { assertTenantId, TENANT_HEADER } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import type { ProvisionCommand, ProvisioningRequestView, TenantView } from '../views.ts';
import { problemHandler, requireBearer, validationError } from './problem.ts';

export type { ProvisionCommand } from '../views.ts';

/**
 * API interna do `tenancy` (spec 002, T032; research R12; REQ-TEN-023): `/v1/internal/tenancy/*`,
 * chamada só por serviços pela rede interna, com a credencial de serviço `TENANCY_SERVICE_TOKEN`.
 * Nesta spec, a única credencial é a do perfil SRE (CLI); o operador vai em `X-Koovela-Operator`
 * como id técnico, nunca e-mail.
 */
export interface InternalService {
  provision(cmd: ProvisionCommand): Promise<ProvisioningRequestView>;
  status(tenantId: string): Promise<TenantView | undefined>;
}

export interface InternalRoutesOptions {
  readonly service: InternalService;
  readonly token: string | undefined;
  /** `X-Koovela-Inject-Failure` só em local/test (quickstart §2). */
  readonly allowFaultInjection: boolean;
}

const uuidv7 = z.string().refine((s) => {
  try {
    assertTenantId(s);
    return true;
  } catch {
    return false;
  }
}, 'UUIDv7 esperado');
const provisionBody = z.strictObject({ tenant_id: uuidv7, synthetic: z.boolean().default(false) });
const idempotencyKey = z.string().min(1).max(128);
const operator = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i).refine((s) => !s.includes('@'));

const parse = <T>(schema: z.ZodType<T>, value: unknown, pointer: string): T => {
  const r = schema.safeParse(value);
  if (!r.success) throw validationError(r.error, pointer);
  return r.data;
};

export async function internalRoutes(app: FastifyInstance, opts: InternalRoutesOptions): Promise<void> {
  problemHandler(app);
  app.addHook('onRequest', async (req) => requireBearer(req, opts.token));
  const actorOf = (h: unknown) => ({ type: 'sre' as const, id: h === undefined ? 'sre' : parse(operator, h, '/headers/x-koovela-operator') });
  const correlationId = () => currentContext()?.correlation_id ?? newId();

  app.post('/v1/internal/tenancy/tenants', async (req, reply) => {
    const key = parse(idempotencyKey, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parse(provisionBody, req.body, '/body');
    const actor = actorOf(req.headers['x-koovela-operator']);
    const inject = opts.allowFaultInjection ? Number(req.headers['x-koovela-inject-failure'] ?? 0) : 0;
    const view = await opts.service.provision({
      tenantId: body.tenant_id,
      idempotencyKey: key,
      synthetic: body.synthetic,
      actor,
      correlationId: correlationId(),
      ...(Number.isInteger(inject) && inject > 0 ? { injectFailures: Math.min(inject, 10) } : {}),
    });
    return reply.status(202).send(view);
  });

  app.get<{ Params: { tenant_id: string } }>('/v1/internal/tenancy/tenants/:tenant_id', async (req) => {
    const id = parse(uuidv7, req.params.tenant_id, '/path/tenant_id');
    // Chamada em nome de um tenant (X-Tenant-Id, REQ-TEN-042) só enxerga o próprio: outro → 404,
    // sem revelar que existe (REQ-TEN-044). Sem o cabeçalho, é operação (perfil SRE).
    const onBehalf = req.headers[TENANT_HEADER];
    if (onBehalf !== undefined && onBehalf !== id) throw new AppError('tenancy.tenant_not_found', 404, { vars: { tenant_id: id } });
    const view = await opts.service.status(id);
    if (!view) throw new AppError('tenancy.tenant_not_found', 404, { vars: { tenant_id: id } });
    return view;
  });
}

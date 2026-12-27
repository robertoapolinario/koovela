import { AppError } from '@koovela/platform-errors';
import { trustedActor, trustedRoles } from '@koovela/platform-tenancy';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { SchedulingPorts } from '../clients/index.ts';
import type { Caller } from '../context.ts';
import { requestUuid } from '../events.ts';
import { listIdleLimits, saveIdleLimits, type AdminCaller, type IdleLimits, type IdleLimitsVersion } from '../idle/limits.ts';
import { idleResults, type IdlePeriod, type IdleResults } from '../idle/results.ts';
import { getIdleRule, saveIdleRule, type IdleRuleDeps, type IdleRulePatch, type IdleRuleView } from '../idle/rule.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { assertRoles, tenantCaller } from './caller.ts';
import { parseWith } from './problem.ts';

const uuid = z.uuid();
const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const hours = z.number().int().min(0).max(720);
const bps = z.number().int().min(0).max(10_000);
const days = z.number().int().min(1).max(3650);
const perWeek = z.number().int().min(1).max(50);

const ruleQuery = z.strictObject({ business_id: uuid });

const MAX_PERIOD_DAYS = 366;
const resultsQuery = z
  .strictObject({ business_id: uuid, from: z.iso.date(), to: z.iso.date() })
  .refine((q) => q.from <= q.to && Date.parse(q.to) - Date.parse(q.from) < MAX_PERIOD_DAYS * 86_400_000, { path: ['to'], message: 'O período precisa ter de 1 a 366 dias' });

/** `IdleRuleInput` do contrato waitlist-idle.openapi.yaml. */
const ruleBody = z.strictObject({
  business_id: uuid,
  enabled: z.boolean(),
  service_ids: z.array(uuid).max(500).optional(),
  professional_ids: z.array(uuid).max(500).optional(),
  weekdays: z.array(z.number().int().min(1).max(7)).max(7).optional(),
  time_windows: z
    .array(z.strictObject({ from: localTime, to: localTime }).refine((w) => w.from < w.to, { path: ['to'], message: 'O fim precisa ser depois do início' }))
    .max(10)
    .optional(),
  lead_min_hours: hours.optional(),
  lead_max_hours: hours.optional(),
  discount_bps: bps.optional(),
  eligible_since_days: days.optional(),
  max_offers_per_consumer_week: perWeek.optional(),
});

/** `IdleLimitsInput`: edição única, com justificativa (D61). */
const limitsBody = z
  .strictObject({
    justification: z.string().trim().min(10).max(500),
    eligible_since_days_max: days,
    discount_bps_max: bps,
    lead_min_hours: hours,
    lead_max_hours: hours,
    max_offers_per_consumer_week: perWeek,
  })
  .refine((l) => l.lead_max_hours > l.lead_min_hours, { path: ['lead_max_hours'], message: 'A antecedência máxima precisa ser maior que a mínima' });

const unique = <T>(list: readonly T[] | undefined) => list && [...new Set(list)];

/** Operações usadas pelas rotas; injetáveis para o teste de contrato. */
export interface IdleOps {
  readRule(tenantId: string, businessId: string): Promise<IdleRuleView>;
  saveRule(c: Caller, businessId: string, patch: IdleRulePatch): Promise<IdleRuleView>;
  results(tenantId: string, businessId: string, period: IdlePeriod): Promise<IdleResults>;
  limits(): Promise<readonly IdleLimitsVersion[]>;
  saveLimits(caller: AdminCaller, limits: IdleLimits, justification: string): Promise<IdleLimitsVersion>;
}

export interface IdleRoutesOptions {
  readonly spaces: SchedulingSpaces;
  readonly ports: SchedulingPorts;
  readonly gatewayToken: () => string | undefined;
  readonly releaseIdleOn: (ctx: { readonly tenantId?: string | undefined }) => boolean;
  readonly now?: (() => Date) | undefined;
  readonly ops?: Partial<IdleOps> | undefined;
}

function defaultOps(opts: IdleRoutesOptions): IdleOps {
  const deps = (tenantId: string): IdleRuleDeps => ({ tenant: opts.spaces.tenant(tenantId), platform: opts.spaces.platform, ports: opts.ports, now: opts.now });
  return {
    readRule: (tenantId, businessId) => getIdleRule(deps(tenantId), tenantId, businessId),
    saveRule: (c, businessId, patch) => saveIdleRule(deps(c.tenantId), c, businessId, patch),
    results: (tenantId, businessId, period) => idleResults(deps(tenantId), tenantId, businessId, period),
    limits: () => listIdleLimits(opts.spaces.platform),
    saveLimits: (caller, limits, justification) => saveIdleLimits(opts.spaces.platform, caller, limits, justification, opts.now?.() ?? new Date()),
  };
}

/** Regra de horário ocioso do negócio, P08 (T031), e limites da plataforma, G29 (T051). */
export function registerIdleRoutes(app: FastifyInstance, opts: IdleRoutesOptions): void {
  const ops: IdleOps = { ...defaultOps(opts), ...opts.ops };

  const ownerOf = (req: FastifyRequest): Caller => {
    const c = tenantCaller(req, opts.gatewayToken());
    if (!opts.releaseIdleOn({ tenantId: c.tenantId })) throw new AppError('platform.not_found', 404);
    assertRoles(c, ['owner']);
    return c;
  };

  app.get('/v1/tenant/idle-rule', async (req) => {
    const c = ownerOf(req);
    return ops.readRule(c.tenantId, parseWith(ruleQuery, req.query, '/query').business_id);
  });

  app.put('/v1/tenant/idle-rule', async (req) => {
    const c = ownerOf(req);
    const { business_id: businessId, ...body } = parseWith(ruleBody, req.body, '/body');
    return ops.saveRule(c, businessId, { ...body, service_ids: unique(body.service_ids), professional_ids: unique(body.professional_ids), weekdays: unique(body.weekdays)?.sort() });
  });

  app.get('/v1/tenant/idle-rule/results', async (req) => {
    const c = ownerOf(req);
    const { business_id: businessId, ...period } = parseWith(resultsQuery, req.query, '/query');
    const { revenue_cents: revenue, discount_cents: discount, fee_cents: fee, ...counts } = await ops.results(c.tenantId, businessId, period);
    return { ...counts, revenue_cents: Number(revenue), discount_cents: Number(discount), fee_cents: fee === null ? null : Number(fee) };
  });

  // Os limites não dependem da flag: a Gestão os confere antes de liberar a função para o primeiro negócio.
  const adminOf = (req: FastifyRequest): AdminCaller => {
    const actor = trustedActor(req.headers, opts.gatewayToken());
    if (!actor) throw new AppError('platform.unauthorized', 401);
    const profile = (['growth', 'sre'] as const).find((r) => trustedRoles(req.headers, opts.gatewayToken()).includes(r));
    if (actor.kind !== 'platform_admin' || !profile) throw new AppError('authz.forbidden', 403);
    const requestId = requestUuid(req.id);
    return { accountId: actor.subject_id, profile, ip: String(req.headers['x-koovela-client-ip'] ?? req.ip), requestId, correlationId: requestUuid(String(req.headers['x-correlation-id'] ?? requestId)) };
  };

  app.get('/v1/admin/idle-limits', async (req) => {
    adminOf(req);
    const versions = await ops.limits();
    return { current: versions[0], versions };
  });

  app.put('/v1/admin/idle-limits', async (req) => {
    const caller = adminOf(req);
    const { justification, ...limits } = parseWith(limitsBody, req.body, '/body');
    return ops.saveLimits(caller, limits, justification);
  });
}

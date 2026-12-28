import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { TENANT_HEADER, trustedTenant } from '@koovela/platform-tenancy';
import type { WorkforceSpaces } from '../tenant-db.ts';
import type { WorkforcePorts } from '../ports.ts';
import type { ObjectStore } from '@koovela/platform-media';
import { createProfessional, endEngagement, listEligibleProfessionals, listProfessionals, loadProfessional, setProfessionalServices, updateProfessional } from '../professionals/professionals.ts';
import { checkTimeOffConflict, createSchedule, deleteSchedule, getWorkIntervals, listSchedules } from '../schedules/schedules.ts';
import { cancelTimeOff, createTimeOff, decideTimeOff, listTimeOff } from '../time-off/time-off.ts';
import { listSwaps, progressSwap, proposeSwap } from '../swaps/swaps.ts';
import { archiveCommissionRule, getCommissionSettings, getMyCommissions, getProfessionalCommissions, listCommissionRules, quoteCommission, setCommissionSettings, upsertCommissionRule } from '../commission/commission.ts';
import { getMyProProfile, updateMyProProfile, uploadMyProPhoto } from '../pro/pro.ts';
import { listPublicProfessionals } from '../public/public.ts';
import { publicTenant, tenantCaller } from './caller.ts';
import { registerPortfolioRoutes } from './portfolio.ts';
import { moneySchema, parseWith, problemHandler, requireBearer } from './problem.ts';

export interface WorkforceRoutesOptions {
  readonly spaces: WorkforceSpaces;
  readonly ports: WorkforcePorts;
  readonly store: ObjectStore;
  readonly cdnBaseUrl: string;
  readonly maxBytes: number;
  readonly gatewayToken: () => string | undefined;
  readonly serviceToken: () => string | undefined;
  readonly releaseOn: (ctx: { readonly tenantId?: string | undefined }) => boolean;
  readonly now?: (() => Date) | undefined;
}

const uuid = z.uuid();
const dateIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const timeIso = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const createProBody = z.strictObject({
  business_id: uuid.optional(),
  display_name: z.string().trim().min(1).max(80),
  email: z.email().max(254).optional(),
  phone_optional: z.string().max(20).optional(),
  branch_ids: z.array(uuid).optional(),
  engagement_kind: z.enum(['clt', 'pj', 'commissioned', 'station_lessee']),
  start_date: dateIso,
  specialties: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  bio: z.string().max(600).optional(),
  council: z.string().max(24).optional(),
  registration_number: z.string().max(32).optional(),
  registration_uf: z.string().length(2).optional(),
});

const patchProBody = z.strictObject({
  display_name: z.string().trim().min(1).max(80).optional(),
  branch_ids: z.array(uuid).optional(),
  engagement_kind: z.enum(['clt', 'pj', 'commissioned', 'station_lessee']).optional(),
  engagement_effective_from: dateIso.optional(),
  specialties: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  bio: z.string().max(600).nullable().optional(),
  council: z.string().max(24).nullable().optional(),
  registration_number: z.string().max(32).nullable().optional(),
  registration_uf: z.string().length(2).nullable().optional(),
  photo_url: z.string().max(512).nullable().optional(),
});

const servicesBody = z.strictObject({
  items: z.array(
    z.strictObject({
      item_kind: z.enum(['service', 'combo']),
      item_id: uuid,
      duration_min: z.number().int().min(5).max(600).nullable().optional(),
      price: moneySchema.nullable().optional(),
      valid_from: z.iso.datetime().optional(),
    }),
  ),
});

const createScheduleBody = z.strictObject({
  branch_id: uuid,
  valid_from: dateIso,
  valid_to: dateIso.nullable().optional(),
  intervals: z.array(z.strictObject({ weekday: z.number().int().min(1).max(7), start: timeIso, end: timeIso })),
  dry_run: z.boolean().optional(),
});

const createTimeOffBody = z.strictObject({
  professional_id: uuid.optional(),
  starts_at: z.iso.datetime(),
  ends_at: z.iso.datetime(),
  all_day: z.boolean().optional(),
  kind: z.enum(['vacation', 'day_off', 'absence', 'block', 'other']),
  reason: z.string().max(200).optional(),
});

const decideTimeOffBody = z.strictObject({
  decision: z.enum(['approve', 'reject']),
  reason: z.string().max(200).optional(),
});

const proposeSwapBody = z.strictObject({
  branch_id: uuid.optional(),
  peer_id: uuid,
  date_a: dateIso,
  date_b: dateIso,
});

const progressSwapBody = z.strictObject({ reason: z.string().max(200).optional() }).optional();

const settingsBody = z.strictObject({
  business_id: uuid,
  base: z.enum(['full', 'discounted']),
  deduct_payment_fees: z.boolean().optional(),
  valid_from: z.iso.datetime().optional(),
});

const upsertRuleBody = z.strictObject({
  business_id: uuid,
  level: z.enum(['business', 'professional', 'service', 'professional_service']),
  professional_id: uuid.optional(),
  service_id: uuid.optional(),
  rate_bps: z.number().int().min(0).max(10_000),
  owner_share_bps: z.number().int().min(0).max(10_000).optional(),
  floor: moneySchema.nullable().optional(),
  cap: moneySchema.nullable().optional(),
  valid_from: z.iso.datetime().optional(),
});

const quoteBody = z.strictObject({
  professional_id: uuid,
  service_id: uuid,
  at: z.iso.datetime().optional(),
  rule_version_id: uuid.optional(),
  settings_version_id: uuid.optional(),
  full_price: moneySchema,
  discount: moneySchema,
  payment_fees: moneySchema.optional(),
  package_session: z.strictObject({ total: moneySchema, sessions: z.number().int().min(1), index: z.number().int().min(1) }).optional(),
});

const patchSelfProfileBody = z.strictObject({
  display_name: z.string().trim().min(1).max(80).optional(),
  bio: z.string().max(600).nullable().optional(),
  specialties: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
});

const endBody = z.strictObject({
  end_date: dateIso,
  end_immediately: z.boolean().optional(),
});

export async function workforceRoutes(app: FastifyInstance, opts: WorkforceRoutesOptions): Promise<void> {
  problemHandler(app);
  await app.register(multipart, { limits: { fileSize: opts.maxBytes, files: 1 } });

  const gw = () => opts.gatewayToken();
  const svc = () => opts.serviceToken();

  const assertFlag = (req: FastifyRequest, tenantId?: string) => {
    if (req.url.startsWith('/v1/internal/')) return;
    if (!opts.releaseOn({ tenantId })) throw new AppError('platform.not_found', 404);
  };

  // --- Tenant panel endpoints ---
  app.get('/v1/tenant/professionals', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const q = parseWith(
      z.object({ business_id: uuid.optional(), branch_id: uuid.optional(), include_inactive: z.coerce.boolean().optional() }),
      req.query,
      '/query',
    );
    const items = await listProfessionals(opts.spaces.tenant(c.tenantId), c, {
      businessId: q.business_id,
      branchId: q.branch_id,
      includeInactive: q.include_inactive,
    });
    return { items, next_cursor: null };
  });

  app.post('/v1/tenant/professionals', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const body = parseWith(createProBody, req.body, '/body');
    const pro = await createProfessional({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, body);
    return reply.status(201).send(pro);
  });

  app.get<{ Params: { professional_id: string } }>('/v1/tenant/professionals/:professional_id', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    return loadProfessional(opts.spaces.tenant(c.tenantId), c, req.params.professional_id);
  });

  app.patch<{ Params: { professional_id: string } }>('/v1/tenant/professionals/:professional_id', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const body = parseWith(patchProBody, req.body, '/body');
    return updateProfessional({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, req.params.professional_id, body);
  });

  app.put<{ Params: { professional_id: string } }>('/v1/tenant/professionals/:professional_id/services', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const body = parseWith(servicesBody, req.body, '/body');
    return setProfessionalServices({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, req.params.professional_id, body.items);
  });

  app.post<{ Params: { professional_id: string } }>('/v1/tenant/professionals/:professional_id/end', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const body = parseWith(endBody, req.body, '/body');
    return endEngagement({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, req.params.professional_id, body);
  });

  // --- Schedules ---
  app.get<{ Params: { professional_id: string } }>('/v1/tenant/professionals/:professional_id/schedules', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const q = parseWith(z.object({ branch_id: uuid.optional() }), req.query, '/query');
    const items = await listSchedules(opts.spaces.tenant(c.tenantId), c, req.params.professional_id, q.branch_id);
    return { items };
  });

  app.post<{ Params: { professional_id: string } }>('/v1/tenant/professionals/:professional_id/schedules', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const body = parseWith(createScheduleBody, req.body, '/body');
    const res = await createSchedule({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, req.params.professional_id, body);
    return reply.status(201).send(res);
  });

  app.delete<{ Params: { professional_id: string; schedule_id: string } }>('/v1/tenant/professionals/:professional_id/schedules/:schedule_id', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    await deleteSchedule({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, req.params.professional_id, req.params.schedule_id);
    return reply.status(204).send();
  });

  // --- Time-off & blocks ---
  app.get('/v1/tenant/time-off', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const q = parseWith(
      z.object({
        professional_id: uuid.optional(),
        branch_id: uuid.optional(),
        state: z.enum(['requested', 'approved', 'rejected', 'expired', 'direct', 'canceled']).optional(),
        from: z.iso.datetime().optional(),
        to: z.iso.datetime().optional(),
      }),
      req.query,
      '/query',
    );
    const items = await listTimeOff({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, {
      professionalId: q.professional_id,
      branchId: q.branch_id,
      state: q.state,
      from: q.from,
      to: q.to,
    });
    return { items, next_cursor: null };
  });

  app.post('/v1/tenant/time-off', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const body = parseWith(createTimeOffBody, req.body, '/body');
    const created = await createTimeOff({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, body);
    return reply.status(201).send(created);
  });

  app.post<{ Params: { time_off_id: string } }>('/v1/tenant/time-off/:time_off_id/decision', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const body = parseWith(decideTimeOffBody, req.body, '/body');
    return decideTimeOff({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, req.params.time_off_id, body);
  });

  app.delete<{ Params: { time_off_id: string } }>('/v1/tenant/time-off/:time_off_id', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    return cancelTimeOff({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, req.params.time_off_id);
  });

  // --- Shift swaps ---
  app.get('/v1/tenant/shift-swaps', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const q = parseWith(z.object({ branch_id: uuid.optional(), state: z.enum(['proposed', 'peer_accepted', 'approved', 'rejected', 'canceled']).optional() }), req.query, '/query');
    const items = await listSwaps(opts.spaces.tenant(c.tenantId), c, { branchId: q.branch_id, state: q.state });
    return { items, next_cursor: null };
  });

  app.post('/v1/tenant/shift-swaps', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const body = parseWith(proposeSwapBody, req.body, '/body');
    const created = await proposeSwap({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, body);
    return reply.status(201).send(created);
  });

  app.post<{ Params: { swap_id: string; step: string } }>('/v1/tenant/shift-swaps/:swap_id/:step', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const step = parseWith(z.enum(['accept', 'approve', 'reject', 'cancel']), req.params.step, '/path/step');
    const body = parseWith(progressSwapBody, req.body ?? undefined, '/body');
    return progressSwap({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, req.params.swap_id, step, body?.reason);
  });

  // --- Commissions (tenant) ---
  app.get('/v1/tenant/commission/settings', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const q = parseWith(z.object({ business_id: uuid }), req.query, '/query');
    return getCommissionSettings(opts.spaces.tenant(c.tenantId), q.business_id);
  });

  app.put('/v1/tenant/commission/settings', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const body = parseWith(settingsBody, req.body, '/body');
    return setCommissionSettings({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, body);
  });

  app.get('/v1/tenant/commission/rules', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const q = parseWith(z.object({ business_id: uuid.optional(), professional_id: uuid.optional() }), req.query, '/query');
    const items = await listCommissionRules(opts.spaces.tenant(c.tenantId), c, { businessId: q.business_id, professionalId: q.professional_id });
    return { items };
  });

  app.post('/v1/tenant/commission/rules', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const body = parseWith(upsertRuleBody, req.body, '/body');
    return upsertCommissionRule({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, body);
  });

  app.delete<{ Params: { rule_id: string } }>('/v1/tenant/commission/rules/:rule_id', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    await archiveCommissionRule({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, req.params.rule_id);
    return reply.status(204).send();
  });

  app.post('/v1/tenant/commission/simulate', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const body = parseWith(quoteBody, req.body, '/body');
    return quoteCommission(opts.spaces.tenant(c.tenantId), body);
  });

  app.get<{ Params: { professional_id: string } }>('/v1/tenant/professionals/:professional_id/commissions', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const q = parseWith(z.object({ period: z.enum(['week', 'month']).optional(), date: dateIso.optional() }), req.query, '/query');
    return getProfessionalCommissions({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, req.params.professional_id, q);
  });

  // --- Portfolio (/v1/pro/portfolio & /v1/tenant/portfolio; spec 007 US7, T054) ---
  registerPortfolioRoutes(app, {
    spaces: opts.spaces,
    ports: opts.ports,
    store: opts.store,
    cdnBaseUrl: opts.cdnBaseUrl,
    maxBytes: opts.maxBytes,
    gatewayToken: gw,
    assertFlag,
    now: opts.now,
  });

  // --- Pro self-service (/v1/pro/*) ---
  app.get('/v1/pro/commissions', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const q = parseWith(z.object({ period: z.enum(['week', 'month']).optional(), date: dateIso.optional() }), req.query, '/query');
    return getMyCommissions({ tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, now: opts.now }, c, q);
  });

  app.get('/v1/pro/profile', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    return getMyProProfile(opts.spaces.tenant(c.tenantId), opts.ports, c);
  });

  app.patch('/v1/pro/profile', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    const body = parseWith(patchSelfProfileBody, req.body, '/body');
    return updateMyProProfile(opts.spaces.tenant(c.tenantId), opts.ports, c, body);
  });

  app.post('/v1/pro/profile/photo', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(req, c.tenantId);
    let fileBuf: Buffer | undefined;
    let consent = false;
    for await (const part of req.parts()) {
      if (part.type === 'file' && part.fieldname === 'file') {
        fileBuf = await part.toBuffer();
      } else if (part.type === 'field' && part.fieldname === 'consent') {
        consent = part.value === true || part.value === 'true';
      }
    }
    if (!fileBuf) throw new AppError('platform.validation', 422);
    return uploadMyProPhoto(
      { tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, store: opts.store, cdnBaseUrl: opts.cdnBaseUrl, maxBytes: opts.maxBytes, now: opts.now },
      c,
      fileBuf,
      consent,
    );
  });

  // --- Public storefront ---
  app.get<{ Params: { slug: string } }>('/v1/public/:slug/professionals', async (req) => {
    const tenantId = publicTenant(req, gw());
    assertFlag(req, tenantId);
    const q = parseWith(z.object({ branch_id: uuid.optional(), service_id: uuid.optional() }), req.query, '/query');
    return listPublicProfessionals(opts.spaces.tenant(tenantId), req.params.slug, { branchId: q.branch_id, serviceId: q.service_id });
  });

  // --- Internal contracts (for 008, 009, 012, 018) ---
  app.get<{ Params: { professional_id: string } }>('/v1/internal/workforce/professionals/:professional_id', async (req) => {
    requireBearer(req, svc());
    const tenantId = parseWith(uuid, req.headers[TENANT_HEADER] ?? trustedTenant(req.headers, gw()), `/headers/${TENANT_HEADER}`);
    return loadProfessional(
      opts.spaces.tenant(tenantId),
      { accountId: '00000000-0000-7000-8000-000000000000', tenantId, roles: ['owner'], branchScope: null, ip: req.ip, requestId: req.id, correlationId: req.id },
      req.params.professional_id,
    );
  });

  app.get<{ Params: { professional_id: string } }>('/v1/internal/workforce/professionals/:professional_id/work-intervals', async (req) => {
    requireBearer(req, svc());
    const tenantId = parseWith(uuid, req.headers[TENANT_HEADER] ?? trustedTenant(req.headers, gw()), `/headers/${TENANT_HEADER}`);
    const q = parseWith(z.object({ branch_id: uuid, from: z.iso.datetime(), to: z.iso.datetime() }), req.query, '/query');
    return getWorkIntervals({ tenant: opts.spaces.tenant(tenantId), ports: opts.ports, now: opts.now }, tenantId, req.params.professional_id, q.branch_id, q.from, q.to);
  });

  app.get('/v1/internal/workforce/eligible-professionals', async (req) => {
    requireBearer(req, svc());
    const tenantId = parseWith(uuid, req.headers[TENANT_HEADER] ?? trustedTenant(req.headers, gw()), `/headers/${TENANT_HEADER}`);
    const q = parseWith(z.object({ branch_id: uuid, item_kind: z.enum(['service', 'combo']), item_id: uuid }), req.query, '/query');
    const items = await listEligibleProfessionals(opts.spaces.tenant(tenantId), q.branch_id, q.item_kind, q.item_id);
    return { items };
  });

  app.get<{ Params: { professional_id: string } }>('/v1/internal/workforce/professionals/:professional_id/time-off/check', async (req) => {
    requireBearer(req, svc());
    const tenantId = parseWith(uuid, req.headers[TENANT_HEADER] ?? trustedTenant(req.headers, gw()), `/headers/${TENANT_HEADER}`);
    const q = parseWith(z.object({ from: z.iso.datetime(), to: z.iso.datetime() }), req.query, '/query');
    return checkTimeOffConflict(opts.spaces.tenant(tenantId), req.params.professional_id, q.from, q.to);
  });

  app.post('/v1/internal/workforce/commission/quote', async (req) => {
    requireBearer(req, svc());
    const tenantId = parseWith(uuid, req.headers[TENANT_HEADER] ?? trustedTenant(req.headers, gw()), `/headers/${TENANT_HEADER}`);
    const body = parseWith(quoteBody, req.body, '/body');
    return quoteCommission(opts.spaces.tenant(tenantId), body);
  });
}

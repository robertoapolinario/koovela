import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { TENANT_HEADER, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';
import type { Caller } from '../business/context.ts';
import type { BranchInput } from '../branches/branches.ts';
import type { OpeningHours } from '../hours/hours.ts';
import type { StartInput } from '../onboarding/orchestrator.ts';
import type { ProfileInput } from '../client-profile/profile.ts';
import type { DocType } from '../client-profile/terms.ts';
import type { PublicResult } from '../public/business.ts';
import type { Source } from '../public/visits.ts';
import type { SupportActor } from '../slugs/support-change.ts';
import { actorOf, clientIp, tenantCaller, trace } from './caller.ts';
import { problemHandler, requireBearer, validationError } from './problem.ts';

/**
 * Rotas da spec 005 (T026/T033/T041/T057/T064; contracts/business.openapi.yaml): onboarding, slug,
 * negócio, filiais, horário, cadastro e termos, página pública e as ações mínimas do back-office. A
 * matriz (no gateway) decide o papel; aqui ficam o recorte por filial e as regras do domínio.
 */
type Any = Record<string, unknown>;
export interface BusinessApi {
  startOnboarding(actor: { accountId: string; correlationId: string }, idem: string, input: StartInput): Promise<Any>;
  progress(accountId: string): Promise<Any>;
  checkSlug(slug: string): Promise<Any>;
  verticals(): Promise<Any[]>;
  cep(cep: string): Promise<Any | null>;
  getProfile(c: Caller): Promise<Any>;
  upsertProfile(c: Caller, input: ProfileInput): Promise<Any>;
  lookupCnpj(cnpj: string): Promise<Any | null>;
  terms(c: Caller): Promise<Any[]>;
  termsPending(tenantId: string): Promise<boolean>;
  acceptTerms(c: Caller, input: { documentType: DocType; version: string; sha256: string }): Promise<Any>;
  listBusinesses(c: Caller): Promise<Any[]>;
  createBusiness(c: Caller, input: { name: string; verticalCode: string; slug?: string | undefined }): Promise<Any>;
  updateBusiness(c: Caller, id: string, patch: { name?: string | undefined; description?: string | null | undefined; slug?: string | undefined; verticalCode?: string | undefined; healthDepositCents?: bigint | null | undefined }): Promise<Any>;
  readiness(c: Caller, id: string): Promise<Any>;
  publish(c: Caller, id: string): Promise<Any>;
  unpublish(c: Caller, id: string): Promise<void>;
  uploadMedia(c: Caller, id: string, kind: 'logo' | 'cover', body: Buffer): Promise<Any>;
  qr(c: Caller, id: string, branchId: string | undefined, format: 'svg' | 'pdf'): Promise<{ body: string | Uint8Array; contentType: string; filename: string; link: string }>;
  visits(c: Caller, id: string, from: string, to: string): Promise<Any>;
  listBranches(c: Caller, businessId: string): Promise<Any[]>;
  createBranch(c: Caller, input: BranchInput): Promise<Any>;
  updateBranch(c: Caller, id: string, patch: BranchInput): Promise<Any>;
  cloneBranch(c: Caller, id: string, name?: string | undefined): Promise<Any>;
  changeBranchState(c: Caller, id: string, to: 'active' | 'paused' | 'closed'): Promise<Any>;
  getHours(c: Caller, id: string): Promise<Any>;
  setHours(c: Caller, id: string, hours: OpeningHours): Promise<Any>;
  holidays(c: Caller, id: string, year: number): Promise<Any[]>;
  publicBusiness(tenantId: string, slug: string, branch: string | undefined): Promise<PublicResult>;
  recordVisit(tenantId: string, slug: string, branch: string | undefined, src: Source): Promise<void>;
  depositRange(): Promise<Any | null>;
  setDepositRange(admin: { accountId: string; profile: 'sre'; ip: string; requestId: string; correlationId: string }, input: { minCents: bigint; maxCents: bigint; justification: string }): Promise<Any>;
  supportChangeSlug(actor: SupportActor, input: { oldSlug: string; newSlug: string; justification: string; blockOld?: boolean }): Promise<Any>;
  publishTerms(input: { documentType: DocType; version: string; url: string; sha256: string; effectiveAt?: Date | undefined }): Promise<void>;
  fakeEvent(input: { tenantId: string; eventType: string; data: Record<string, unknown> }): Promise<{ event_id: string }>;
  internalBranchHours(tenantId: string, branchId: string): Promise<Any>;
  internalBusinessesSummary(tenantId: string): Promise<Any>;
  internalBusinessDocument?(tenantId: string, businessId: string): Promise<Any>;
}

const uuid = z.uuid();
const slugRe = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/;
const address = z.strictObject({
  cep: z.string().regex(/^\d{5}-?\d{3}$/),
  street: z.string().max(160).optional(),
  number: z.string().max(20).optional(),
  complement: z.string().max(80).optional(),
  neighborhood: z.string().max(120).optional(),
  city: z.string().max(120).optional(),
  state: z.string().length(2).optional(),
  geo_point: z.strictObject({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
  visibility: z.enum(['full', 'neighborhood']).optional(),
});
const timeRe = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const interval = z.strictObject({ start: z.string().regex(timeRe), end: z.string().regex(timeRe) });
const positiveCents = z.union([z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), z.string().regex(/^[1-9]\d{0,14}$/)]).transform((v) => BigInt(v));
const b = {
  start: z.strictObject({
    path: z.enum(['solo', 'network']),
    business_name: z.string().trim().min(1).max(80),
    vertical_code: z.string().max(48),
    slug: z.string().regex(slugRe).optional(),
    solo_location: address.optional(),
    acquisition: z.strictObject({ channel: z.string().max(16).optional(), ref: z.string().max(128).optional() }).optional(),
  }),
  profile: z.strictObject({ person_type: z.enum(['individual', 'company']), document: z.string().regex(/^\d{11}$|^\d{14}$/), legal_name: z.string().trim().min(1).max(160), trade_name: z.string().max(160).optional(), fiscal_address: address.optional() }),
  terms: z.strictObject({ document_type: z.enum(['terms', 'privacy']), version: z.string().min(1).max(16), document_sha256: z.string().regex(/^[a-f0-9]{64}$/) }),
  createBusiness: z.strictObject({ name: z.string().trim().min(1).max(80), vertical_code: z.string().max(48), slug: z.string().regex(slugRe).optional() }),
  business: z.strictObject({ name: z.string().trim().min(1).max(80).optional(), vertical_code: z.string().max(48).optional(), slug: z.string().regex(slugRe).optional(), description: z.string().max(1000).nullable().optional(), health_deposit_cents: positiveCents.nullable().optional() }),
  branch: z.strictObject({
    business_id: uuid.optional(),
    name: z.string().trim().min(1).max(80).optional(),
    address: address.optional(),
    contact_phone: z.string().max(20).nullable().optional(),
    show_phone: z.boolean().optional(),
    timezone: z.string().max(64).optional(),
    slug: z.string().regex(slugRe).nullable().optional(),
    accessibility: z.array(z.string()).max(8).optional(),
  }),
  clone: z.strictObject({ name: z.string().trim().min(1).max(80).optional() }).optional(),
  state: z.strictObject({ to_state: z.enum(['active', 'paused', 'closed']) }),
  hours: z.strictObject({
    timezone: z.string().max(64),
    weekly: z.array(z.strictObject({ weekday: z.number().int().min(1).max(7), intervals: z.array(interval).max(6) })).max(7),
    exceptions: z.array(z.strictObject({ date: z.iso.date(), kind: z.enum(['closed', 'special_hours']), intervals: z.array(interval).max(6).default([]), source: z.enum(['suggested_holiday', 'manual']).default('manual'), holiday_code: z.string().max(64).nullable().optional(), confirmed: z.boolean().optional() })).max(400).default([]),
  }),
  range: z.strictObject({ min_cents: positiveCents, max_cents: positiveCents, currency: z.literal('BRL'), justification: z.string().trim().min(10).max(500) }),
  slugChange: z.strictObject({ new_slug: z.string().regex(slugRe), justification: z.string().trim().min(10).max(500), block_old: z.boolean().optional() }),
  visit: z.strictObject({ src: z.enum(['link', 'qr', 'direct']).optional(), branch: z.string().max(50).optional() }).optional(),
};

function parse<T extends z.ZodType>(schema: T, value: unknown, base: string): z.output<T> {
  const r = schema.safeParse(value);
  if (!r.success) throw validationError(r.error, base);
  return r.data;
}
const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? Number(x) : x))) as unknown;
const branchInput = (i: z.output<typeof b.branch>): BranchInput => ({
  businessId: i.business_id,
  name: i.name,
  address: i.address ? { ...i.address, cep: i.address.cep.replace('-', '') } : undefined,
  contactPhone: i.contact_phone,
  showPhone: i.show_phone,
  timezone: i.timezone,
  slug: i.slug,
  accessibility: i.accessibility,
});

export async function businessRoutes(
  app: FastifyInstance,
  opts: {
    readonly api: BusinessApi;
    readonly gatewayToken: () => string | undefined;
    readonly serviceToken?: () => string | undefined;
    readonly allowFakeEvents?: boolean;
    readonly maxUploadBytes?: number;
    /** Flag de liberação da spec 005 (T068; REQ-FLG-012): sem ela, liberada (testes). */
    readonly releaseOn?: (ctx: { readonly tenantId?: string | undefined }) => boolean;
  },
): Promise<void> {
  problemHandler(app);
  await app.register(multipart, { limits: { fileSize: opts.maxUploadBytes ?? 6 * 1024 * 1024, files: 1, fields: 2 } });
  const gw = () => opts.gatewayToken();
  const caller = (req: FastifyRequest) => tenantCaller(req, gw());

  // Onboarding (conta de equipe sem tenant: papel `staff_no_tenant`, REQ-IDN-083).
  const released = (tenantId?: string) => opts.releaseOn?.({ tenantId }) ?? true;
  app.post('/v1/onboarding/clients', async (req, reply) => {
    const a = actorOf(req, gw(), ['staff']);
    // Desligada: o onboarding self-service não existe para quem chama (404, sem revelar a flag).
    if (!released()) throw new AppError('platform.not_found', 404);
    const idem = req.headers['idempotency-key'];
    if (typeof idem !== 'string') throw new AppError('platform.validation', 400, { errors: [{ pointer: '/headers/Idempotency-Key', code: 'required' }] });
    const i = parse(b.start, req.body, '/body');
    const out = await opts.api.startOnboarding({ accountId: a.subject_id, correlationId: trace(req).correlationId }, idem, {
      path: i.path,
      businessName: i.business_name,
      verticalCode: i.vertical_code,
      slug: i.slug,
      soloLocation: i.solo_location ? { ...i.solo_location, cep: i.solo_location.cep.replace('-', '') } : undefined,
      acquisition: i.acquisition,
    });
    return reply.status(202).send(out);
  });
  app.get('/v1/onboarding/progress', async (req) => opts.api.progress(actorOf(req, gw(), ['staff']).subject_id));
  app.get('/v1/verticals', async (_req, reply) => {
    void reply.header('cache-control', 'public, max-age=300');
    return { items: await opts.api.verticals() };
  });
  app.get<{ Params: { cep: string } }>('/v1/cep/:cep', async (req) => {
    if (!/^\d{8}$/.test(req.params.cep)) throw new AppError('tenancy.cep_invalid', 422);
    const r = await opts.api.cep(req.params.cep);
    if (!r) throw new AppError('tenancy.cep_not_found', 404);
    return r;
  });
  app.get<{ Querystring: { slug?: string } }>('/v1/slugs/availability', async (req) => {
    const slug = req.query.slug;
    if (typeof slug !== 'string' || slug.length > 80) throw new AppError('platform.validation', 400);
    return opts.api.checkSlug(slug);
  });

  // Cadastro e termos (US6).
  app.get('/v1/tenant/client-profile', async (req) => opts.api.getProfile(caller(req)));
  app.put('/v1/tenant/client-profile', async (req) => {
    const i = parse(b.profile, req.body, '/body');
    return opts.api.upsertProfile(caller(req), { personType: i.person_type, document: i.document, legalName: i.legal_name, tradeName: i.trade_name, fiscalAddress: i.fiscal_address });
  });
  app.get<{ Params: { cnpj: string } }>('/v1/tenant/cnpj-lookup/:cnpj', async (req) => {
    caller(req);
    const r = await opts.api.lookupCnpj(req.params.cnpj);
    if (!r) throw new AppError('tenancy.cnpj_not_found', 404);
    return r;
  });
  app.get('/v1/tenant/terms', async (req) => ({ items: await opts.api.terms(caller(req)) }));
  app.post('/v1/tenant/terms', async (req, reply) => {
    const i = parse(b.terms, req.body, '/body');
    return reply.status(201).send(await opts.api.acceptTerms(caller(req), { documentType: i.document_type, version: i.version, sha256: i.document_sha256 }));
  });

  // Negócio (US1/US3/US4).
  app.get('/v1/tenant/businesses', async (req) => ({ items: await opts.api.listBusinesses(caller(req)) }));
  app.post('/v1/tenant/businesses', async (req, reply) => {
    const i = parse(b.createBusiness, req.body, '/body');
    return reply.status(201).send(await opts.api.createBusiness(caller(req), { name: i.name, verticalCode: i.vertical_code, slug: i.slug }));
  });
  app.patch<{ Params: { business_id: string } }>('/v1/tenant/businesses/:business_id', async (req) => {
    const id = parse(uuid, req.params.business_id, '/path/business_id');
    const i = parse(b.business, req.body ?? {}, '/body');
    return opts.api.updateBusiness(caller(req), id, { name: i.name, description: i.description, slug: i.slug, verticalCode: i.vertical_code, healthDepositCents: i.health_deposit_cents });
  });
  app.get<{ Params: { business_id: string } }>('/v1/tenant/businesses/:business_id/readiness', async (req) => opts.api.readiness(caller(req), parse(uuid, req.params.business_id, '/path/business_id')));
  app.post<{ Params: { business_id: string } }>('/v1/tenant/businesses/:business_id/publish', async (req) => opts.api.publish(caller(req), parse(uuid, req.params.business_id, '/path/business_id')));
  app.post<{ Params: { business_id: string } }>('/v1/tenant/businesses/:business_id/unpublish', async (req) => {
    await opts.api.unpublish(caller(req), parse(uuid, req.params.business_id, '/path/business_id'));
    return { state: 'unpublished' };
  });
  app.post<{ Params: { business_id: string } }>('/v1/tenant/businesses/:business_id/media', async (req, reply) => {
    const c = caller(req);
    const id = parse(uuid, req.params.business_id, '/path/business_id');
    if (!req.isMultipart()) throw new AppError('media.unsupported_type', 415);
    let kind: 'logo' | 'cover' | undefined;
    let file: Buffer | undefined;
    for await (const part of req.parts()) {
      if (part.type === 'field' && part.fieldname === 'kind' && (part.value === 'logo' || part.value === 'cover')) kind = part.value;
      if (part.type === 'file' && part.fieldname === 'file') {
        file = await part.toBuffer();
        if (part.file.truncated) throw new AppError('media.too_large', 413);
      }
    }
    if (!kind || !file) throw new AppError('platform.validation', 400);
    return reply.status(201).send(await opts.api.uploadMedia(c, id, kind, file));
  });
  app.get<{ Params: { business_id: string }; Querystring: { branch_id?: string; format?: string } }>('/v1/tenant/businesses/:business_id/qr', async (req, reply) => {
    const id = parse(uuid, req.params.business_id, '/path/business_id');
    const branch = req.query.branch_id ? parse(uuid, req.query.branch_id, '/query/branch_id') : undefined;
    const format = req.query.format === 'pdf' ? 'pdf' : 'svg';
    const r = await opts.api.qr(caller(req), id, branch, format);
    void reply.header('content-type', r.contentType).header('content-disposition', `attachment; filename="${r.filename}"`).header('cache-control', 'no-store');
    return reply.send(typeof r.body === 'string' ? r.body : Buffer.from(r.body));
  });
  app.get<{ Params: { business_id: string }; Querystring: { from?: string; to?: string } }>('/v1/tenant/businesses/:business_id/visits', async (req) =>
    opts.api.visits(caller(req), parse(uuid, req.params.business_id, '/path/business_id'), String(req.query.from ?? ''), String(req.query.to ?? '')),
  );

  // Filiais (US2) e horário (US5).
  app.get<{ Querystring: { business_id?: string } }>('/v1/tenant/branches', async (req) => ({ items: await opts.api.listBranches(caller(req), parse(uuid, req.query.business_id, '/query/business_id')) }));
  app.post('/v1/tenant/branches', async (req, reply) => reply.status(201).send(await opts.api.createBranch(caller(req), branchInput(parse(b.branch, req.body, '/body')))));
  app.patch<{ Params: { branch_id: string } }>('/v1/tenant/branches/:branch_id', async (req) => opts.api.updateBranch(caller(req), parse(uuid, req.params.branch_id, '/path/branch_id'), branchInput(parse(b.branch, req.body ?? {}, '/body'))));
  app.post<{ Params: { branch_id: string } }>('/v1/tenant/branches/:branch_id/clone', async (req, reply) => {
    const i = parse(b.clone, req.body ?? undefined, '/body');
    return reply.status(201).send(await opts.api.cloneBranch(caller(req), parse(uuid, req.params.branch_id, '/path/branch_id'), i?.name));
  });
  app.post<{ Params: { branch_id: string } }>('/v1/tenant/branches/:branch_id/state', async (req) => opts.api.changeBranchState(caller(req), parse(uuid, req.params.branch_id, '/path/branch_id'), parse(b.state, req.body, '/body').to_state));
  app.get<{ Params: { branch_id: string } }>('/v1/tenant/branches/:branch_id/opening-hours', async (req) => opts.api.getHours(caller(req), parse(uuid, req.params.branch_id, '/path/branch_id')));
  app.put<{ Params: { branch_id: string } }>('/v1/tenant/branches/:branch_id/opening-hours', async (req) => {
    const i = parse(b.hours, req.body, '/body');
    return opts.api.setHours(caller(req), parse(uuid, req.params.branch_id, '/path/branch_id'), { timezone: i.timezone, weekly: i.weekly, exceptions: i.exceptions.map((e) => ({ ...e, holiday_code: e.holiday_code ?? null })) });
  });
  app.get<{ Params: { branch_id: string }; Querystring: { year?: string } }>('/v1/tenant/branches/:branch_id/holiday-suggestions', async (req) => {
    const year = req.query.year ? Number(req.query.year) : new Date().getUTCFullYear();
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new AppError('platform.validation', 400);
    return { items: await opts.api.holidays(caller(req), parse(uuid, req.params.branch_id, '/path/branch_id'), year) };
  });

  // Página pública (US4): tenant decidido pelo gateway a partir do slug.
  const publicTenant = (req: FastifyRequest) => {
    const t = trustedTenant(req.headers, gw());
    if (!t) throw new AppError('platform.not_found', 404);
    return t;
  };
  app.get<{ Params: { slug: string }; Querystring: { branch?: string } }>('/v1/public/:slug', async (req, reply: FastifyReply) => {
    const tenant = publicTenant(req);
    // Flag desligada para o tenant: a página ainda não existe para o público (mensagem neutra).
    if (!released(tenant)) return reply.header('cache-control', 'public, s-maxage=60').header('x-robots-tag', 'noindex').send({ status: 'unavailable' });
    const r = await opts.api.publicBusiness(tenant, req.params.slug, req.query.branch);
    if (r.kind === 'not_found') throw new AppError('platform.not_found', 404);
    if (r.kind === 'redirect_to_business') return reply.code(301).header('location', `/v1/public/${r.slug}`).header('cache-control', 'public, max-age=300').send();
    void reply.header('cache-control', 'public, s-maxage=60, stale-while-revalidate=300');
    // Indisponível: 200 com mensagem neutra e fora dos buscadores (REQ-NEG-053).
    if (r.kind === 'unavailable') return reply.header('x-robots-tag', 'noindex').send({ status: 'unavailable' });
    return reply.send(json(r.body));
  });
  app.post<{ Params: { slug: string } }>('/v1/public/:slug/visits', async (req, reply) => {
    const i = parse(b.visit, req.body ?? undefined, '/body');
    await opts.api.recordVisit(publicTenant(req), req.params.slug, i?.branch, i?.src ?? 'direct');
    return reply.status(204).header('cache-control', 'no-store').send();
  });

  // Portão dos termos do gateway (T063): só com a credencial do gateway e o tenant decidido por ela.
  app.get('/v1/internal/tenancy/terms-status', async (req) => {
    const t = trustedTenant(req.headers, gw());
    if (!t) throw new AppError('platform.unauthorized', 401);
    return { pending: await opts.api.termsPending(t) };
  });

  // CLI do SRE (credencial de serviço): versão nova dos termos (T016) e eventos simulados de 006/007 (T027, só local/teste).
  app.post('/v1/internal/tenancy/terms-documents', async (req, reply) => {
    requireBearer(req, opts.serviceToken?.());
    const i = parse(z.strictObject({ document_type: z.enum(['terms', 'privacy']), version: z.string().min(1).max(16), url: z.url(), sha256: z.string().regex(/^[a-f0-9]{64}$/), effective_at: z.iso.datetime().optional() }), req.body, '/body');
    await opts.api.publishTerms({ documentType: i.document_type, version: i.version, url: i.url, sha256: i.sha256, effectiveAt: i.effective_at ? new Date(i.effective_at) : undefined });
    return reply.status(201).send({ document_type: i.document_type, version: i.version });
  });
  app.post('/v1/internal/tenancy/fake-events', async (req, reply) => {
    requireBearer(req, opts.serviceToken?.());
    if (!opts.allowFakeEvents) throw new AppError('platform.not_found', 404);
    const i = parse(z.strictObject({ tenant_id: uuid, event_type: z.enum(['catalog.service.published.v1', 'workforce.professional.availability_set.v1']), data: z.record(z.string(), z.unknown()) }), req.body, '/body');
    return reply.status(202).send(await opts.api.fakeEvent({ tenantId: i.tenant_id, eventType: i.event_type, data: i.data }));
  });
  app.get<{ Params: { branch_id: string } }>('/v1/internal/tenancy/branches/:branch_id/hours', async (req) => {
    requireBearer(req, opts.serviceToken?.());
    const t = parse(uuid, req.headers[TENANT_HEADER], `/headers/${TENANT_HEADER}`);
    const branchId = parse(uuid, req.params.branch_id, '/path/branch_id');
    return opts.api.internalBranchHours(t, branchId);
  });
  app.get('/v1/internal/tenancy/businesses/summary', async (req) => {
    requireBearer(req, opts.serviceToken?.());
    const t = parse(uuid, req.headers[TENANT_HEADER], `/headers/${TENANT_HEADER}`);
    return opts.api.internalBusinessesSummary(t);
  });
  app.get<{ Params: { business_id: string } }>('/v1/internal/tenancy/businesses/:business_id/document', async (req) => {
    requireBearer(req, opts.serviceToken?.());
    if (!opts.api.internalBusinessDocument) throw new AppError('platform.not_found', 404);
    const t = parse(uuid, req.headers[TENANT_HEADER], `/headers/${TENANT_HEADER}`);
    const businessId = parse(uuid, req.params.business_id, '/path/business_id');
    return opts.api.internalBusinessDocument(t, businessId);
  });

  // Back-office mínimo: faixa do sinal de saúde (SRE) e troca de slug (Suporte e SRE).
  const admin = (req: FastifyRequest, allowed: readonly ('sre' | 'support')[]) => {
    const a = actorOf(req, gw(), ['platform_admin']);
    const roles = trustedRoles(req.headers, gw());
    const profile = allowed.find((p) => roles.includes(p));
    if (!profile) throw new AppError('authz.forbidden', 403);
    return { accountId: a.subject_id, profile, ip: clientIp(req), ...trace(req) };
  };
  app.get('/v1/admin/settings/health-deposit-range', async (req) => {
    admin(req, ['sre', 'support']);
    const r = await opts.api.depositRange();
    if (!r) throw new AppError('tenancy.setting_missing', 404);
    return json(r);
  });
  app.put('/v1/admin/settings/health-deposit-range', async (req) => {
    const a = admin(req, ['sre']);
    const i = parse(b.range, req.body, '/body');
    return json(await opts.api.setDepositRange({ ...a, profile: 'sre' }, { minCents: i.min_cents, maxCents: i.max_cents, justification: i.justification }));
  });
  app.post<{ Params: { slug: string } }>('/v1/admin/slugs/:slug/change', async (req) => {
    const a = admin(req, ['support', 'sre']);
    const i = parse(b.slugChange, req.body, '/body');
    return opts.api.supportChangeSlug(a, { oldSlug: req.params.slug, newSlug: i.new_slug, justification: i.justification, blockOld: i.block_old ?? false });
  });
}

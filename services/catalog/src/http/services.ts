import multipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import type { TenancyFallback } from '../business-ref.ts';
import {
  createService,
  createServiceGroup,
  deleteService,
  deleteServiceGroup,
  deleteServicePhoto,
  listServiceGroups,
  listServices,
  listServiceVersions,
  updateService,
  updateServiceGroup,
  uploadServicePhoto,
  type Purger,
} from '../services/services.ts';
import {
  adminCreateSuggestion,
  adminDeleteSuggestion,
  adminListSuggestions,
  adminUpdateSuggestion,
  importCatalogFromBusiness,
  listSuggestionsForBusiness,
} from '../suggestions/suggestions.ts';
import type { CatalogSpaces } from '../tenant-db.ts';
import type { ObjectStore } from '@koovela/platform-media';
import { adminCaller, tenantCaller } from './caller.ts';
import { moneySchema, parseWith } from './problem.ts';

export interface ServiceRoutesOptions {
  readonly spaces: CatalogSpaces;
  readonly gatewayToken: () => string | undefined;
  readonly releaseOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
  readonly store?: ObjectStore | undefined;
  readonly cdnBaseUrl?: string | undefined;
  readonly maxBytes?: number | undefined;
  readonly purge?: Purger | undefined;
  readonly fallback?: TenancyFallback | undefined;
}

const uuid = z.uuid();
const groupCreate = z.strictObject({ business_id: uuid.optional(), name: z.string().trim().min(1).max(80), position: z.number().int().min(0).optional() });
const groupPatch = z.strictObject({ name: z.string().trim().min(1).max(80).optional(), position: z.number().int().min(0).optional() });

const serviceCreate = z.strictObject({
  business_id: uuid.optional(),
  name: z.string().trim().min(1).max(80),
  description: z.string().max(1000).optional(),
  group_id: uuid.nullable().optional(),
  position: z.number().int().min(0).optional(),
  visibility: z.enum(['public', 'internal']).optional(),
  duration_min: z.number().int(),
  prep_min: z.number().int().optional(),
  cleanup_min: z.number().int().optional(),
  price_kind: z.enum(['fixed', 'from']),
  price: moneySchema,
  all_branches: z.boolean().optional(),
  branch_ids: z.array(uuid).optional(),
});

const servicePatch = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(1000).optional(),
  group_id: uuid.nullable().optional(),
  position: z.number().int().min(0).optional(),
  visibility: z.enum(['public', 'internal']).optional(),
  state: z.enum(['active', 'inactive', 'archived']).optional(),
  duration_min: z.number().int().optional(),
  prep_min: z.number().int().optional(),
  cleanup_min: z.number().int().optional(),
  price_kind: z.enum(['fixed', 'from']).optional(),
  price: moneySchema.optional(),
  all_branches: z.boolean().optional(),
  branch_ids: z.array(uuid).optional(),
  valid_from: z.iso.datetime().optional(),
});

const importBody = z.strictObject({ source_business_id: uuid, target_business_id: uuid });
const suggestionCreate = z.strictObject({
  vertical_code: z.string().trim().min(1).max(48),
  name: z.string().trim().min(1).max(80),
  short_description: z.string().max(1000),
  typical_duration_min: z.number().int(),
  position: z.number().int().min(0).optional(),
  enabled: z.boolean().optional(),
});
const suggestionPatch = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  short_description: z.string().max(1000).optional(),
  typical_duration_min: z.number().int().optional(),
  position: z.number().int().min(0).optional(),
  enabled: z.boolean().optional(),
});

export function serviceRoutes(app: FastifyInstance, opts: ServiceRoutesOptions): void {
  const gw = opts.gatewayToken;
  const assertFlag = (tenantId?: string) => {
    if (opts.releaseOn && !opts.releaseOn(tenantId ? { tenantId } : {})) throw new AppError('platform.not_found', 404);
  };
  const sdeps = (tenantId: string) => ({
    tenant: opts.spaces.tenant(tenantId),
    store: opts.store,
    cdnBaseUrl: opts.cdnBaseUrl,
    maxBytes: opts.maxBytes,
    purge: opts.purge,
    fallback: opts.fallback,
  });

  if (!app.hasContentTypeParser('multipart/form-data')) {
    void app.register(multipart, { limits: { fileSize: (opts.maxBytes ?? 5_000_000) + 1024 } });
  }

  app.get<{ Querystring: { business_id?: string; cursor?: string; limit?: string } }>('/v1/tenant/catalog/groups', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    return listServiceGroups(sdeps(c.tenantId), c, { businessId: req.query.business_id, cursor: req.query.cursor, limit });
  });
  app.post('/v1/tenant/catalog/groups', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const body = parseWith(groupCreate, req.body, '/body');
    return reply.status(201).send(await createServiceGroup(sdeps(c.tenantId), c, body));
  });
  app.patch<{ Params: { group_id: string } }>('/v1/tenant/catalog/groups/:group_id', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const gid = parseWith(uuid, req.params.group_id, '/params/group_id');
    const body = parseWith(groupPatch, req.body, '/body');
    return updateServiceGroup(sdeps(c.tenantId), c, gid, body);
  });
  app.delete<{ Params: { group_id: string } }>('/v1/tenant/catalog/groups/:group_id', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const gid = parseWith(uuid, req.params.group_id, '/params/group_id');
    await deleteServiceGroup(sdeps(c.tenantId), c, gid);
    return reply.status(204).send();
  });

  app.get<{ Querystring: { business_id?: string; branch_id?: string; state?: 'active' | 'inactive' | 'archived'; cursor?: string; limit?: string } }>(
    '/v1/tenant/catalog/services',
    async (req) => {
      const c = tenantCaller(req, gw());
      assertFlag(c.tenantId);
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      return listServices(sdeps(c.tenantId), c, {
        businessId: req.query.business_id,
        branchId: req.query.branch_id,
        state: req.query.state,
        cursor: req.query.cursor,
        limit,
      });
    },
  );
  app.post('/v1/tenant/catalog/services', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const body = parseWith(serviceCreate, req.body, '/body');
    return reply.status(201).send(await createService(sdeps(c.tenantId), c, body));
  });
  app.patch<{ Params: { service_id: string } }>('/v1/tenant/catalog/services/:service_id', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const sid = parseWith(uuid, req.params.service_id, '/params/service_id');
    const body = parseWith(servicePatch, req.body, '/body');
    return updateService(sdeps(c.tenantId), c, sid, { ...body, valid_from: body.valid_from ? new Date(body.valid_from) : undefined });
  });
  app.delete<{ Params: { service_id: string } }>('/v1/tenant/catalog/services/:service_id', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const sid = parseWith(uuid, req.params.service_id, '/params/service_id');
    await deleteService(sdeps(c.tenantId), c, sid);
    return reply.status(204).send();
  });

  app.post<{ Params: { service_id: string } }>('/v1/tenant/catalog/services/:service_id/photos', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const sid = parseWith(uuid, req.params.service_id, '/params/service_id');
    let fileBuf: Buffer | undefined;
    let declared = false;
    for await (const part of req.parts()) {
      if (part.type === 'file' && part.fieldname === 'file') {
        fileBuf = await part.toBuffer();
      } else if (part.type === 'field' && part.fieldname === 'image_usage_declared') {
        declared = String(part.value) === 'true' || String(part.value) === '1';
      }
    }
    if (!fileBuf) throw new AppError('platform.validation_failed', 422);
    return reply.status(201).send(await uploadServicePhoto(sdeps(c.tenantId), c, sid, { body: fileBuf, imageUsageDeclared: declared }));
  });

  app.delete<{ Params: { service_id: string; media_id: string } }>('/v1/tenant/catalog/services/:service_id/photos/:media_id', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const sid = parseWith(uuid, req.params.service_id, '/params/service_id');
    const mid = parseWith(uuid, req.params.media_id, '/params/media_id');
    await deleteServicePhoto(sdeps(c.tenantId), c, sid, mid);
    return reply.status(204).send();
  });

  app.get<{ Params: { service_id: string }; Querystring: { cursor?: string; limit?: string } }>('/v1/tenant/catalog/services/:service_id/versions', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const sid = parseWith(uuid, req.params.service_id, '/params/service_id');
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    return listServiceVersions(sdeps(c.tenantId), c, sid, { cursor: req.query.cursor, limit });
  });

  app.get<{ Querystring: { business_id?: string } }>('/v1/tenant/catalog/suggestions', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    return listSuggestionsForBusiness({ platform: opts.spaces.platform, tenant: opts.spaces.tenant(c.tenantId), fallback: opts.fallback }, c, req.query.business_id);
  });

  app.post('/v1/tenant/catalog/import', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const body = parseWith(importBody, req.body, '/body');
    return reply.status(201).send(await importCatalogFromBusiness(sdeps(c.tenantId), c, body));
  });

  // Back-office de sugestões por vertical (Gestão: sre | growth)
  app.get<{ Querystring: { vertical_code?: string; cursor?: string; limit?: string } }>('/v1/admin/catalog/suggestions', async (req) => {
    adminCaller(req, gw());
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    return adminListSuggestions(opts.spaces.platform, { verticalCode: req.query.vertical_code, cursor: req.query.cursor, limit });
  });
  app.post('/v1/admin/catalog/suggestions', async (req, reply) => {
    const c = adminCaller(req, gw());
    const body = parseWith(suggestionCreate, req.body, '/body');
    return reply.status(201).send(await adminCreateSuggestion(opts.spaces.platform, c, body));
  });
  app.patch<{ Params: { suggestion_id: string } }>('/v1/admin/catalog/suggestions/:suggestion_id', async (req) => {
    const c = adminCaller(req, gw());
    const id = parseWith(uuid, req.params.suggestion_id, '/params/suggestion_id');
    const body = parseWith(suggestionPatch, req.body, '/body');
    return adminUpdateSuggestion(opts.spaces.platform, c, id, body);
  });
  app.delete<{ Params: { suggestion_id: string } }>('/v1/admin/catalog/suggestions/:suggestion_id', async (req, reply) => {
    const c = adminCaller(req, gw());
    const id = parseWith(uuid, req.params.suggestion_id, '/params/suggestion_id');
    await adminDeleteSuggestion(opts.spaces.platform, c, id);
    return reply.status(204).send();
  });
}

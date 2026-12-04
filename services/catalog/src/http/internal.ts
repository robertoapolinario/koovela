import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { TENANT_HEADER } from '@koovela/platform-tenancy';
import { getComboPlan, getPackageVersionAt, getServiceVersionAt, getVersionById, type InternalCache } from '../internal/resolve.ts';
import type { CatalogSpaces } from '../tenant-db.ts';
import { parseWith, requireBearer } from './problem.ts';

const uuid = z.uuid();
const atQuery = z.strictObject({ branch_id: uuid, at: z.iso.datetime() });
const pkgAtQuery = z.strictObject({ at: z.iso.datetime() });

function internalTenant(req: FastifyRequest): string {
  const raw = req.headers[TENANT_HEADER];
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) throw new AppError('tenancy.context_missing', 400);
  return parsed.data;
}

export function internalRoutes(
  app: FastifyInstance,
  opts: {
    readonly spaces: CatalogSpaces;
    readonly serviceToken: () => string | undefined;
    readonly cache?: InternalCache | undefined;
  },
): void {
  const token = () => opts.serviceToken();

  app.get<{ Params: { service_id: string }; Querystring: { branch_id?: string; at?: string } }>(
    '/v1/internal/catalog/services/:service_id/version',
    async (req) => {
      requireBearer(req, token());
      const tid = internalTenant(req);
      const sid = parseWith(uuid, req.params.service_id, '/params/service_id');
      const q = parseWith(atQuery, req.query, '/query');
      return getServiceVersionAt({ tenant: opts.spaces.tenant(tid), tenantId: tid, cache: opts.cache }, sid, q.branch_id, new Date(q.at));
    },
  );

  app.get<{ Params: { package_id: string }; Querystring: { at?: string } }>(
    '/v1/internal/catalog/packages/:package_id/version',
    async (req) => {
      requireBearer(req, token());
      const tid = internalTenant(req);
      const pid = parseWith(uuid, req.params.package_id, '/params/package_id');
      const q = parseWith(pkgAtQuery, req.query, '/query');
      return getPackageVersionAt({ tenant: opts.spaces.tenant(tid), tenantId: tid, cache: opts.cache }, pid, new Date(q.at));
    },
  );

  app.get<{ Params: { version_id: string } }>('/v1/internal/catalog/versions/:version_id', async (req) => {
    requireBearer(req, token());
    const tid = internalTenant(req);
    const vid = parseWith(uuid, req.params.version_id, '/params/version_id');
    return getVersionById({ tenant: opts.spaces.tenant(tid), tenantId: tid, cache: opts.cache }, vid);
  });

  app.get<{ Params: { combo_id: string }; Querystring: { branch_id?: string; at?: string } }>(
    '/v1/internal/catalog/combos/:combo_id/plan',
    async (req) => {
      requireBearer(req, token());
      const tid = internalTenant(req);
      const cid = parseWith(uuid, req.params.combo_id, '/params/combo_id');
      const q = parseWith(atQuery, req.query, '/query');
      return getComboPlan({ tenant: opts.spaces.tenant(tid), tenantId: tid, cache: opts.cache }, cid, q.branch_id, new Date(q.at));
    },
  );
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import type { TenancyFallback } from '../business-ref.ts';
import { getPublicCatalog, getPublicCatalogItem } from '../public/catalog.ts';
import type { CatalogSpaces } from '../tenant-db.ts';
import { publicTenant } from './caller.ts';
import { parseWith } from './problem.ts';

const uuid = z.uuid();
const itemKindSchema = z.enum(['service', 'combo', 'package']);

export function publicRoutes(
  app: FastifyInstance,
  opts: {
    readonly spaces: CatalogSpaces;
    readonly gatewayToken: () => string | undefined;
    readonly releaseOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
    readonly fallback?: TenancyFallback | undefined;
  },
): void {
  const gw = opts.gatewayToken;
  const assertFlag = (tenantId: string) => {
    if (opts.releaseOn && !opts.releaseOn({ tenantId })) throw new AppError('platform.not_found', 404);
  };

  app.get<{ Params: { slug: string }; Querystring: { branch_id?: string } }>('/v1/public/:slug/catalog', async (req, reply) => {
    const tid = publicTenant(req, gw());
    assertFlag(tid);
    const branchId = req.query.branch_id ? parseWith(uuid, req.query.branch_id, '/query/branch_id') : undefined;
    const res = await getPublicCatalog({ tenant: opts.spaces.tenant(tid), tenantId: tid, fallback: opts.fallback }, req.params.slug, branchId);
    return reply.header('cache-control', 'public, s-maxage=60, stale-while-revalidate=300').send(res);
  });

  app.get<{ Params: { slug: string; item_kind: string; item_id: string }; Querystring: { branch_id?: string } }>(
    '/v1/public/:slug/catalog/items/:item_kind/:item_id',
    async (req, reply) => {
      const tid = publicTenant(req, gw());
      assertFlag(tid);
      const kind = parseWith(itemKindSchema, req.params.item_kind, '/params/item_kind');
      const id = parseWith(uuid, req.params.item_id, '/params/item_id');
      const branchId = req.query.branch_id ? parseWith(uuid, req.query.branch_id, '/query/branch_id') : undefined;
      const res = await getPublicCatalogItem({ tenant: opts.spaces.tenant(tid), tenantId: tid, fallback: opts.fallback }, req.params.slug, kind, id, branchId);
      return reply.header('cache-control', 'public, s-maxage=60, stale-while-revalidate=300').send(res);
    },
  );
}

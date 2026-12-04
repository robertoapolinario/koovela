import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import type { TenancyFallback } from '../business-ref.ts';
import { createPackage, listPackages, updatePackage } from '../packages/packages.ts';
import type { Purger } from '../services/services.ts';
import type { CatalogSpaces } from '../tenant-db.ts';
import { tenantCaller } from './caller.ts';
import { moneySchema, parseWith } from './problem.ts';

const uuid = z.uuid();
const packageCreate = z.strictObject({
  business_id: uuid.optional(),
  name: z.string().trim().min(1).max(80),
  item_kind: z.enum(['service', 'combo']),
  item_id: uuid,
  sessions: z.number().int(),
  price: moneySchema,
  validity_days: z.number().int(),
  scope: z.enum(['purchase_branch', 'all_branches']),
  refund_rule: z.enum(['none', 'proportional_unused', 'proportional_minus_fee']),
  refund_fee: moneySchema.optional(),
  valid_from: z.iso.datetime().optional(),
});

const packagePatch = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  sessions: z.number().int().optional(),
  price: moneySchema.optional(),
  validity_days: z.number().int().optional(),
  scope: z.enum(['purchase_branch', 'all_branches']).optional(),
  refund_rule: z.enum(['none', 'proportional_unused', 'proportional_minus_fee']).optional(),
  refund_fee: moneySchema.nullable().optional(),
  state: z.enum(['active', 'inactive', 'archived']).optional(),
  valid_from: z.iso.datetime().optional(),
});

export function packageRoutes(
  app: FastifyInstance,
  opts: {
    readonly spaces: CatalogSpaces;
    readonly gatewayToken: () => string | undefined;
    readonly releaseOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
    readonly purge?: Purger | undefined;
    readonly fallback?: TenancyFallback | undefined;
  },
): void {
  const gw = opts.gatewayToken;
  const assertFlag = (tenantId: string) => {
    if (opts.releaseOn && !opts.releaseOn({ tenantId })) throw new AppError('platform.not_found', 404);
  };

  app.get<{ Querystring: { business_id?: string; state?: 'active' | 'inactive' | 'archived'; cursor?: string; limit?: string } }>(
    '/v1/tenant/catalog/packages',
    async (req) => {
      const c = tenantCaller(req, gw());
      assertFlag(c.tenantId);
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      return listPackages({ tenant: opts.spaces.tenant(c.tenantId), purge: opts.purge, fallback: opts.fallback }, c, {
        businessId: req.query.business_id,
        state: req.query.state,
        cursor: req.query.cursor,
        limit,
      });
    },
  );

  app.post('/v1/tenant/catalog/packages', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const body = parseWith(packageCreate, req.body, '/body');
    return reply.status(201).send(
      await createPackage(
        { tenant: opts.spaces.tenant(c.tenantId), purge: opts.purge, fallback: opts.fallback },
        c,
        { ...body, valid_from: body.valid_from ? new Date(body.valid_from) : undefined },
      ),
    );
  });

  app.patch<{ Params: { package_id: string } }>('/v1/tenant/catalog/packages/:package_id', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const id = parseWith(uuid, req.params.package_id, '/params/package_id');
    const body = parseWith(packagePatch, req.body, '/body');
    return updatePackage(
      { tenant: opts.spaces.tenant(c.tenantId), purge: opts.purge, fallback: opts.fallback },
      c,
      id,
      { ...body, valid_from: body.valid_from ? new Date(body.valid_from) : undefined },
    );
  });
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import type { TenancyFallback } from '../business-ref.ts';
import { createCombo, listCombos, updateCombo } from '../combos/combos.ts';
import type { Purger } from '../services/services.ts';
import type { CatalogSpaces } from '../tenant-db.ts';
import { tenantCaller } from './caller.ts';
import { moneySchema, parseWith } from './problem.ts';

const uuid = z.uuid();
const comboCreate = z.strictObject({
  business_id: uuid.optional(),
  name: z.string().trim().min(1).max(80),
  steps: z.array(uuid),
  gap_min: z.number().int().optional(),
  price: moneySchema,
  valid_from: z.iso.datetime().optional(),
});

const comboPatch = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  steps: z.array(uuid).optional(),
  gap_min: z.number().int().optional(),
  price: moneySchema.optional(),
  state: z.enum(['active', 'inactive', 'archived']).optional(),
  valid_from: z.iso.datetime().optional(),
});

export function comboRoutes(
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

  app.get<{ Querystring: { business_id?: string; branch_id?: string; state?: 'active' | 'inactive' | 'archived'; cursor?: string; limit?: string } }>(
    '/v1/tenant/catalog/combos',
    async (req) => {
      const c = tenantCaller(req, gw());
      assertFlag(c.tenantId);
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      return listCombos({ tenant: opts.spaces.tenant(c.tenantId), purge: opts.purge, fallback: opts.fallback }, c, {
        businessId: req.query.business_id,
        branchId: req.query.branch_id,
        state: req.query.state,
        cursor: req.query.cursor,
        limit,
      });
    },
  );

  app.post('/v1/tenant/catalog/combos', async (req, reply) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const body = parseWith(comboCreate, req.body, '/body');
    return reply.status(201).send(
      await createCombo(
        { tenant: opts.spaces.tenant(c.tenantId), purge: opts.purge, fallback: opts.fallback },
        c,
        { ...body, valid_from: body.valid_from ? new Date(body.valid_from) : undefined },
      ),
    );
  });

  app.patch<{ Params: { combo_id: string } }>('/v1/tenant/catalog/combos/:combo_id', async (req) => {
    const c = tenantCaller(req, gw());
    assertFlag(c.tenantId);
    const id = parseWith(uuid, req.params.combo_id, '/params/combo_id');
    const body = parseWith(comboPatch, req.body, '/body');
    return updateCombo(
      { tenant: opts.spaces.tenant(c.tenantId), purge: opts.purge, fallback: opts.fallback },
      c,
      id,
      { ...body, valid_from: body.valid_from ? new Date(body.valid_from) : undefined },
    );
  });
}

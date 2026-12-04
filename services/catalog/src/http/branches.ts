import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { setBranchAvailability } from '../branches/branches.ts';
import type { TenancyFallback } from '../business-ref.ts';
import type { Purger } from '../services/services.ts';
import type { CatalogSpaces } from '../tenant-db.ts';
import { tenantCaller } from './caller.ts';
import { moneySchema, parseWith } from './problem.ts';

const uuid = z.uuid();
const branchBody = z.strictObject({
  available: z.boolean().optional(),
  price: moneySchema.nullable().optional(),
  valid_from: z.iso.datetime().optional(),
});

export function branchRoutes(
  app: FastifyInstance,
  opts: {
    readonly spaces: CatalogSpaces;
    readonly gatewayToken: () => string | undefined;
    readonly releaseOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
    readonly purge?: Purger | undefined;
    readonly fallback?: TenancyFallback | undefined;
  },
): void {
  app.put<{ Params: { service_id: string; branch_id: string } }>('/v1/tenant/catalog/services/:service_id/branches/:branch_id', async (req) => {
    const c = tenantCaller(req, opts.gatewayToken());
    if (opts.releaseOn && !opts.releaseOn({ tenantId: c.tenantId })) throw new AppError('platform.not_found', 404);
    const sid = parseWith(uuid, req.params.service_id, '/params/service_id');
    const bid = parseWith(uuid, req.params.branch_id, '/params/branch_id');
    const body = parseWith(branchBody, req.body, '/body');
    return setBranchAvailability(
      { tenant: opts.spaces.tenant(c.tenantId), purge: opts.purge, fallback: opts.fallback },
      c,
      sid,
      bid,
      { ...body, valid_from: body.valid_from ? new Date(body.valid_from) : undefined },
    );
  });
}

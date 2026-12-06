import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { computeAvailability } from '../availability/free-slots.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { publicTenant } from './caller.ts';
import { parseWith } from './problem.ts';

const uuid = z.uuid();
const dateIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export interface PublicRoutesOptions {
  readonly spaces: SchedulingSpaces;
  readonly ports: SchedulingPorts;
  readonly cache?: FreeTimeCache | undefined;
  readonly gatewayToken: () => string | undefined;
  readonly assertFlag: (req: FastifyRequest, tenantId?: string) => void;
  readonly now?: (() => Date) | undefined;
}

export function registerPublicRoutes(app: FastifyInstance, opts: PublicRoutesOptions): void {
  app.get<{ Params: { slug: string } }>('/v1/public/:slug/availability', async (req) => {
    const tenantId = publicTenant(req, opts.gatewayToken());
    opts.assertFlag(req, tenantId);
    const q = parseWith(
      z.object({
        branch_id: uuid,
        item_kind: z.enum(['service', 'combo']),
        item_id: uuid,
        professional_id: uuid.optional(),
        subject_id: uuid.optional(),
        from: dateIso,
        days: z.coerce.number().int().min(1).max(14).default(7),
      }),
      req.query,
      '/query',
    );
    return computeAvailability(
      { tenant: opts.spaces.tenant(tenantId), ports: opts.ports, cache: opts.cache, now: opts.now },
      {
        tenantId,
        slug: req.params.slug,
        branchId: q.branch_id,
        itemKind: q.item_kind,
        itemId: q.item_id,
        professionalId: q.professional_id,
        subjectId: q.subject_id,
        fromDateIso: q.from,
        days: q.days,
        mode: 'consumer',
      },
    );
  });
}

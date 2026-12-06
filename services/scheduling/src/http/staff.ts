import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { computeStaffAvailability } from '../availability/staff.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { forbidden, notFound, reachesBranch } from '../context.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { assertRoles, tenantCaller } from './caller.ts';
import { parseWith } from './problem.ts';

const uuid = z.uuid();
const dateIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export interface StaffRoutesOptions {
  readonly spaces: SchedulingSpaces;
  readonly ports: SchedulingPorts;
  readonly cache?: FreeTimeCache | undefined;
  readonly gatewayToken: () => string | undefined;
  readonly assertFlag: (req: FastifyRequest, tenantId?: string) => void;
  readonly now?: (() => Date) | undefined;
}

export function registerStaffRoutes(app: FastifyInstance, opts: StaffRoutesOptions): void {
  app.get('/v1/tenant/availability', async (req) => {
    const c = tenantCaller(req, opts.gatewayToken());
    opts.assertFlag(req, c.tenantId);
    assertRoles(c, ['professional', 'receptionist', 'manager', 'owner', 'support']);
    if (c.roles.includes('support') && !c.supportSessionId && !c.roles.includes('owner')) {
      throw forbidden();
    }
    const q = parseWith(
      z.object({
        branch_id: uuid,
        item_kind: z.enum(['service', 'combo']),
        item_id: uuid,
        professional_id: uuid.optional(),
        subject_id: uuid.optional(),
        from: dateIso,
        days: z.coerce.number().int().min(1).max(31).default(7),
        include_outside_hours: z.coerce.boolean().default(false),
      }),
      req.query,
      '/query',
    );
    if (!reachesBranch(c, q.branch_id)) throw notFound();

    return computeStaffAvailability(
      { tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports, cache: opts.cache, now: opts.now },
      {
        tenantId: c.tenantId,
        branchId: q.branch_id,
        itemKind: q.item_kind,
        itemId: q.item_id,
        professionalId: q.professional_id,
        subjectId: q.subject_id,
        fromDateIso: q.from,
        days: q.days,
        includeOutsideHours: q.include_outside_hours,
      },
    );
  });
}

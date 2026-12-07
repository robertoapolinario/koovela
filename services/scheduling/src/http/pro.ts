import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { getProAgenda } from '../agenda/agenda.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { NoteCrypto } from '../crypto.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { assertRoles, tenantCaller } from './caller.ts';
import { parseWith } from './problem.ts';

const proAgendaQuery = z.strictObject({
  days: z.coerce.number().int().min(1).max(7).default(7),
  date: z.iso.date().optional(),
});

export interface ProAppointmentRoutesOptions {
  readonly spaces: SchedulingSpaces;
  readonly ports: SchedulingPorts;
  readonly getNoteCrypto: () => NoteCrypto;
  readonly gatewayToken: () => string | undefined;
  readonly releaseAppointmentsOn: (ctx: { readonly tenantId?: string | undefined }) => boolean;
  readonly now?: (() => Date) | undefined;
}

const PRO_AGENDA_ROLES = ['professional', 'receptionist', 'manager', 'owner', 'support'] as const;

export function proAppointmentRoutes(app: FastifyInstance, opts: ProAppointmentRoutesOptions): void {
  app.get('/v1/pro/agenda', async (req) => {
    const c = tenantCaller(req, opts.gatewayToken());
    if (!opts.releaseAppointmentsOn({ tenantId: c.tenantId })) {
      throw new AppError('platform.not_found', 404);
    }
    assertRoles(c, PRO_AGENDA_ROLES);
    const q = parseWith(proAgendaQuery, req.query, '/query');
    return getProAgenda(
      {
        tenant: opts.spaces.tenant(c.tenantId),
        projections: opts.spaces.projections,
        ports: opts.ports,
        noteCrypto: opts.getNoteCrypto(),
        now: opts.now,
      },
      {
        tenantId: c.tenantId,
        caller: c,
        days: q.days,
        dateIso: q.date,
      },
    );
  });
}

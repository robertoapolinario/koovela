import { isIP } from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { newId } from '@koovela/platform-outbox';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import type { TeamCaller } from '../../http/caller.ts';
import { parseWith } from '../../http/problem.ts';
import { listConsumerBase, type BaseServiceDeps } from '../base/base.ts';
import { exportConsumerBase } from '../export/export.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const listQuerySchema = z.strictObject({
  business_id: z.uuid().optional(),
  branch_id: z.uuid().optional(),
  q: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const exportBodySchema = z.strictObject({
  business_id: z.uuid().optional(),
  branch_id: z.uuid().optional(),
});

export interface BaseRouteDeps {
  readonly service: BaseServiceDeps;
  readonly teamCaller: (req: FastifyRequest) => TeamCaller;
  readonly now?: (() => Date) | undefined;
}

/** Rotas US6 da spec 020: base de consumidores e exportação (P11). */
export function registerBaseRoutes(app: FastifyInstance, deps: BaseRouteDeps): void {
  const noStore = (reply: FastifyReply) => void reply.header('cache-control', 'no-store');

  app.get('/v1/tenant/consumers', async (req, reply) => {
    noStore(reply);
    const caller = deps.teamCaller(req);
    const q = parseWith(listQuerySchema, req.query, '/query');
    return listConsumerBase(deps.service, caller, {
      businessId: q.business_id,
      branchId: q.branch_id,
      q: q.q,
      limit: q.limit,
    });
  });

  app.post('/v1/tenant/consumers/export', async (req, reply) => {
    noStore(reply);
    const caller = deps.teamCaller(req);
    const body = parseWith(exportBodySchema, req.body ?? {}, '/body');
    const ipRaw = req.headers['x-koovela-client-ip'];
    const requestId = UUID.test(req.id) ? req.id : newId();
    const corr = req.headers[CORRELATION_HEADER];
    return exportConsumerBase(
      deps.service,
      caller,
      { businessId: body.business_id, branchId: body.branch_id },
      {
        ip: typeof ipRaw === 'string' && isIP(ipRaw) ? ipRaw : req.ip,
        requestId,
        correlationId: typeof corr === 'string' && UUID.test(corr) ? corr : requestId,
        now: deps.now,
      },
    );
  });
}

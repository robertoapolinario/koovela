import { isIP } from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { newId } from '@koovela/platform-outbox';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import type { TeamCaller } from '../../http/caller.ts';
import { parseWith } from '../../http/problem.ts';
import type { RequestMeta } from '../consent/consent.ts';
import type { CareAlertsService } from '../alerts/alerts.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createAlertSchema = z.strictObject({
  business_id: z.uuid().optional(),
  body: z.string().min(1).max(140),
});

const bizQuerySchema = z.strictObject({
  business_id: z.uuid().optional(),
});

function metaOf(req: FastifyRequest): RequestMeta {
  const ipRaw = req.headers['x-koovela-client-ip'];
  const uaRaw = req.headers['user-agent'];
  const requestId = UUID.test(req.id) ? req.id : newId();
  const corr = req.headers[CORRELATION_HEADER];
  return {
    ip: typeof ipRaw === 'string' && isIP(ipRaw) ? ipRaw : req.ip,
    userAgent: typeof uaRaw === 'string' ? uaRaw.slice(0, 256) : undefined,
    requestId,
    correlationId: typeof corr === 'string' && UUID.test(corr) ? corr : requestId,
  };
}

export interface CareAlertRouteDeps {
  readonly service: CareAlertsService;
  readonly teamCaller: (req: FastifyRequest) => Promise<TeamCaller>;
}

/** Rotas US3 da spec 020: alertas de cuidado (Cache-Control: no-store). */
export function registerCareAlertRoutes(app: FastifyInstance, deps: CareAlertRouteDeps): void {
  const noStore = (reply: FastifyReply) => void reply.header('cache-control', 'no-store');

  app.get<{ Params: { consumer_id: string } }>('/v1/tenant/consumers/:consumer_id/care-alerts', async (req, reply) => {
    noStore(reply);
    const caller = await deps.teamCaller(req);
    const { consumer_id } = parseWith(z.strictObject({ consumer_id: z.uuid() }), req.params, '/path');
    const q = parseWith(bizQuerySchema, req.query, '/query');
    return deps.service.listAlerts(caller, consumer_id, q.business_id, metaOf(req));
  });

  app.post<{ Params: { consumer_id: string } }>('/v1/tenant/consumers/:consumer_id/care-alerts', async (req, reply) => {
    noStore(reply);
    const caller = await deps.teamCaller(req);
    const { consumer_id } = parseWith(z.strictObject({ consumer_id: z.uuid() }), req.params, '/path');
    const body = parseWith(createAlertSchema, req.body, '/body');
    const created = await deps.service.createAlert(
      caller,
      consumer_id,
      { businessId: body.business_id, body: body.body },
      metaOf(req),
    );
    return reply.status(201).send(created);
  });

  app.delete<{ Params: { alert_id: string } }>('/v1/tenant/care-alerts/:alert_id', async (req, reply) => {
    noStore(reply);
    const caller = await deps.teamCaller(req);
    const { alert_id } = parseWith(z.strictObject({ alert_id: z.uuid() }), req.params, '/path');
    return deps.service.deactivateAlert(caller, alert_id, metaOf(req));
  });
}

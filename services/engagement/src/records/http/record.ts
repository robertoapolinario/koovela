import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { TeamCaller } from '../../http/caller.ts';
import { parseWith } from '../../http/problem.ts';
import type { RecordsService } from '../record/record.ts';

const bizQuerySchema = z.strictObject({
  business_id: z.uuid().optional(),
});

const updateProfileSchema = z.strictObject({
  business_id: z.uuid().optional(),
  preferred_name: z.string().max(120).nullable().optional(),
  preferred_professional_id: z.uuid().nullable().optional(),
  operational_note: z.string().max(500).nullable().optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
});

export interface RecordRouteDeps {
  readonly service: RecordsService;
  readonly teamCaller: (req: FastifyRequest) => Promise<TeamCaller>;
}

/** Rotas US5 da spec 020: ficha do consumidor (P09) e preferências não sensíveis. */
export function registerRecordRoutes(app: FastifyInstance, deps: RecordRouteDeps): void {
  const noStore = (reply: FastifyReply) => void reply.header('cache-control', 'no-store');

  app.get<{ Params: { consumer_id: string } }>('/v1/tenant/consumers/:consumer_id/record', async (req, reply) => {
    noStore(reply);
    const caller = await deps.teamCaller(req);
    const { consumer_id } = parseWith(z.strictObject({ consumer_id: z.uuid() }), req.params, '/path');
    const q = parseWith(bizQuerySchema, req.query, '/query');
    return deps.service.getConsumerRecord(caller, consumer_id, q.business_id);
  });

  app.put<{ Params: { consumer_id: string } }>('/v1/tenant/consumers/:consumer_id/profile', async (req, reply) => {
    noStore(reply);
    const caller = await deps.teamCaller(req);
    const { consumer_id } = parseWith(z.strictObject({ consumer_id: z.uuid() }), req.params, '/path');
    const body = parseWith(updateProfileSchema, req.body, '/body');
    return deps.service.updateConsumerProfile(caller, consumer_id, {
      businessId: body.business_id,
      preferredName: body.preferred_name,
      preferredProfessionalId: body.preferred_professional_id,
      operationalNote: body.operational_note,
      tags: body.tags,
    });
  });
}

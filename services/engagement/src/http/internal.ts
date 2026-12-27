import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { readRatings } from '../reviews/projections/summary.ts';
import type { EngagementSpaces } from '../tenant-db.ts';
import { parseWith } from './problem.ts';

const QuerySchema = z.strictObject({
  scope: z.enum(['business', 'branch', 'professional']),
  ids: z.string().transform((v) => v.split(',')).pipe(z.array(z.uuid()).min(1).max(100)),
});

/** Notas para a busca (spec 024). Só outro serviço chama; o gateway não expõe `/v1/internal`. */
export function registerInternalRatingRoutes(app: FastifyInstance, spaces: EngagementSpaces, requireService: (req: FastifyRequest) => void): void {
  app.get('/v1/internal/ratings', async (req) => {
    requireService(req);
    const { scope, ids } = parseWith(QuerySchema, req.query, '/query');
    return { items: await readRatings(spaces, scope, ids) };
  });
}

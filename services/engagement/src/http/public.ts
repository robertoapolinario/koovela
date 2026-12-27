import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import type { PublicReviews } from '../reviews/public/public-reviews.ts';
import { parseWith } from './problem.ts';

const ParamsSchema = z.object({ slug: z.string().regex(/^[a-z0-9-]{1,63}$/) });
const ListQuerySchema = z.strictObject({ branch_id: z.uuid().optional(), professional_id: z.uuid().optional(), cursor: z.string().max(200).optional() });

/** Avaliações e notas da página do estabelecimento, sem login. O gateway troca o slug pelo tenant. */
export function registerPublicReviewRoutes(app: FastifyInstance, reviews: PublicReviews, tenantOf: (req: FastifyRequest) => string): void {
  const slugOf = (req: FastifyRequest): string => {
    const r = ParamsSchema.safeParse(req.params);
    if (!r.success) throw new AppError('platform.not_found', 404);
    return r.data.slug;
  };
  app.get('/v1/public/:slug/reviews', async (req) => reviews.list(tenantOf(req), slugOf(req), parseWith(ListQuerySchema, req.query, '/query')));
  app.get('/v1/public/:slug/ratings', async (req) => reviews.ratings(tenantOf(req), slugOf(req)));
}

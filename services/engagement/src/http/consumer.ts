import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { REVIEW_TAGS } from '../reviews/rules.ts';
import type { ReviewInput, ReviewSubmission } from '../reviews/submit/submit.ts';
import { parseWith } from './problem.ts';

const PATH = '/v1/consumer/appointments/:appointment_id/review';

const ParamsSchema = z.object({ appointment_id: z.uuid() });
const ReviewInputSchema = z.strictObject({
  rating: z.number().int().min(1).max(5),
  tags: z.array(z.enum(REVIEW_TAGS)).max(REVIEW_TAGS.length).default([]),
  show_first_name: z.boolean().default(true),
  comment: z
    .string()
    .trim()
    .max(1000)
    .nullish()
    .transform((v) => v || null),
});
const KeySchema = z.string().min(1).max(255);

export function registerConsumerReviewRoutes(app: FastifyInstance, reviews: ReviewSubmission, caller: (req: FastifyRequest) => string): void {
  const appointmentOf = (req: FastifyRequest): string => {
    const r = ParamsSchema.safeParse(req.params);
    if (!r.success) throw new AppError('platform.not_found', 404);
    return r.data.appointment_id;
  };
  const inputOf = (req: FastifyRequest): ReviewInput => parseWith(ReviewInputSchema, req.body, '/body');

  app.get(PATH, async (req) => reviews.get(caller(req), appointmentOf(req)));

  app.post(PATH, async (req, reply) => {
    const consumerId = caller(req);
    const key = parseWith(KeySchema, req.headers['idempotency-key'], '/headers/idempotency-key');
    return reply.code(201).send(await reviews.submit(consumerId, appointmentOf(req), inputOf(req), key));
  });

  app.patch(PATH, async (req) => reviews.edit(caller(req), appointmentOf(req), inputOf(req)));

  app.delete(PATH, async (req, reply) => {
    await reviews.remove(caller(req), appointmentOf(req));
    return reply.code(204).send();
  });
}

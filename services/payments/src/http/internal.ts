import { timingSafeEqual } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import type { FastifyRequest } from 'fastify';
import type { z } from 'zod';

function tokensEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Credencial de serviço das rotas `/v1/internal/payments` (`PAYMENTS_SERVICE_TOKEN`). */
export function requireService(req: FastifyRequest, expected: string | undefined): void {
  const raw = req.headers.authorization;
  const token = typeof raw === 'string' && raw.startsWith('Bearer ') ? raw.slice(7) : '';
  if (!expected || !token || !tokensEqual(token, expected)) throw new AppError('platform.unauthorized', 401);
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new AppError('validation.failed', 400);
  return r.data;
}

import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z, type ZodError } from 'zod';
import { t } from '@koovela/i18n';
import { AppError, PlatformErrors, toProblem, type FieldError } from '@koovela/platform-errors';
import { parseMoneyInput } from '../services/money.ts';

export function problemHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    const path = req.url.split('?')[0] ?? '/';
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    const appErr = err instanceof AppError ? err : status >= 400 && status < 500 ? PlatformErrors.clientError(status) : PlatformErrors.internal();
    if (appErr.status >= 500) req.log.error({ err }, 'erro no catalog');
    void reply.status(appErr.status).type('application/problem+json').send(toProblem(appErr, req.id, t, path));
  });
}

export const validationError = (e: ZodError, base: string): AppError =>
  PlatformErrors.validation(
    e.issues.map((i): FieldError => ({ pointer: `${base}${i.path.length ? `/${i.path.join('/')}` : ''}`, code: i.code })),
  );

export function parseWith<S extends z.ZodType>(schema: S, raw: unknown, base: string): z.output<S> {
  const r = schema.safeParse(raw);
  if (!r.success) throw validationError(r.error, base);
  return r.data;
}

export const unauthorized = (): AppError => new AppError('platform.unauthorized', 401);

export function requireBearer(req: FastifyRequest, token: string | undefined): void {
  const h = req.headers.authorization;
  const got = typeof h === 'string' && h.startsWith('Bearer ') ? Buffer.from(h.slice(7)) : undefined;
  const want = token ? Buffer.from(token) : undefined;
  if (!got || !want || got.length !== want.length || !timingSafeEqual(got, want)) throw unauthorized();
}

export const moneySchema = z
  .strictObject({
    amount_cents: z.union([z.number().int().min(0), z.bigint()]),
    currency: z.literal('BRL'),
  })
  .transform((v) => parseMoneyInput(v));

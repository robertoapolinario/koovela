import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodError } from 'zod';
import { t } from '@koovela/i18n';
import { AppError, PlatformErrors, toProblem, type FieldError } from '@koovela/platform-errors';

/** Problem Details (REQ-FND-073) nas rotas do `tenancy`, num escopo encapsulado do Fastify. */
export function problemHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    const path = req.url.split('?')[0] ?? '/';
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    const appErr = err instanceof AppError ? err : status >= 400 && status < 500 ? PlatformErrors.clientError(status) : PlatformErrors.internal();
    if (appErr.status >= 500) req.log.error({ err }, 'erro no tenancy');
    void reply.status(appErr.status).type('application/problem+json').send(toProblem(appErr, req.id, t, path));
  });
}

export const validationError = (e: ZodError, base: string): AppError =>
  PlatformErrors.validation(
    e.issues.map((i): FieldError => ({ pointer: `${base}${i.path.length ? `/${i.path.join('/')}` : ''}`, code: i.code })),
  );

export const unauthorized = (): AppError => new AppError('platform.unauthorized', 401);

/** Credencial de serviço: `Authorization: Bearer <token>`. Sem token configurado, nada passa. */
export function requireBearer(req: FastifyRequest, token: string | undefined): void {
  const h = req.headers.authorization;
  const got = typeof h === 'string' && h.startsWith('Bearer ') ? Buffer.from(h.slice(7)) : undefined;
  const want = token ? Buffer.from(token) : undefined;
  if (!got || !want || got.length !== want.length || !timingSafeEqual(got, want)) throw unauthorized();
}

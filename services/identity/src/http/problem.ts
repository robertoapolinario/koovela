import type { FastifyInstance } from 'fastify';
import type { ZodError } from 'zod';
import { t } from '@koovela/i18n';
import { AppError, PlatformErrors, toProblem, type FieldError } from '@koovela/platform-errors';

/** Problem Details (REQ-FND-073) nas rotas do `identity`, num escopo encapsulado do Fastify. */
export function problemHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    const path = req.url.split('?')[0] ?? '/';
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    const appErr = err instanceof AppError ? err : status >= 400 && status < 500 ? PlatformErrors.clientError(status) : PlatformErrors.internal();
    // Sem corpo nem dados da pessoa no log (CONST: sem PII em log).
    if (appErr.status >= 500) req.log.error({ err: { name: (err as Error).name, code: appErr.code } }, 'erro no identity');
    if (appErr.code === 'identity.otp_rate_limited') void reply.header('retry-after', String(appErr.vars.retry_after ?? 60));
    void reply.status(appErr.status).type('application/problem+json').send(toProblem(appErr, req.id, t, path));
  });
}

export const validationError = (e: ZodError, base: string): AppError =>
  PlatformErrors.validation(e.issues.map((i): FieldError => ({ pointer: `${base}${i.path.length ? `/${i.path.join('/')}` : ''}`, code: i.code })));

export function parseWith<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: ZodError } }, value: unknown, pointer: string): T {
  const r = schema.safeParse(value);
  if (!r.success) throw validationError(r.error, pointer);
  return r.data;
}

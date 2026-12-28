import type { FastifyInstance } from 'fastify';
import type { ZodType } from 'zod';
import { t } from '@koovela/i18n';
import { AppError, PlatformErrors, toProblem, type FieldError } from '@koovela/platform-errors';

export function parseWith<T>(schema: ZodType<T>, value: unknown, pointer: string): T {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  throw PlatformErrors.validation(
    r.error.issues.map((i): FieldError => ({ pointer: [pointer, ...i.path.map(String)].join('/'), code: i.code })),
  );
}

export function problemHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    const appErr = err instanceof AppError ? err : status >= 400 && status < 500 ? PlatformErrors.clientError(status) : PlatformErrors.internal();
    if (appErr.status >= 500) req.log.error({ err }, 'erro no notification');
    if (appErr.code === 'identity.otp_rate_limited') void reply.header('retry-after', String(appErr.vars.retry_after ?? 60));
    // O caminho do link de gestão e do descadastro leva um segredo: `instance` fica de fora.
    return reply.status(appErr.status).type('application/problem+json').send(toProblem(appErr, req.id, t));
  });
}

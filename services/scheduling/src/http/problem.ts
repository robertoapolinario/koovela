import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodError, ZodType } from 'zod';
import { t } from '@koovela/i18n';
import { AppError, PlatformErrors, toProblem, type FieldError } from '@koovela/platform-errors';

export function validationError(error: ZodError, basePointer: string): AppError {
  return PlatformErrors.validation(
    error.issues.map((i): FieldError => ({
      pointer: `${basePointer}${i.path.length ? `/${i.path.map(String).join('/')}` : ''}`,
      code: i.code,
    })),
  );
}

export function parseWith<T>(schema: ZodType<T>, value: unknown, pointer: string): T {
  const r = schema.safeParse(value);
  if (!r.success) throw validationError(r.error, pointer);
  return r.data;
}

export function bearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const [scheme, token] = header.split(' ', 2);
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined;
}

export function tokensEqual(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function requireBearer(req: FastifyRequest, expected: string | undefined): void {
  if (!expected || !tokensEqual(bearerToken(req.headers.authorization), expected)) {
    throw new AppError('platform.unauthorized', 401);
  }
}

export interface SlotAlternativeDto {
  readonly start: string;
  readonly professional_id: string;
  readonly kind: 'nearest_same_professional' | 'same_time_other_professional';
}

export class SlotTakenError extends AppError {
  readonly alternatives: readonly SlotAlternativeDto[];

  constructor(
    code:
      | 'scheduling.slot_taken'
      | 'scheduling.hold_limit_reached'
      | 'scheduling.hold_extension_not_allowed'
      | 'scheduling.hold_expired'
      | 'scheduling.outside_work_hours'
      | 'scheduling.time_off_conflict',
    status: 409 | 410,
    alternatives: readonly SlotAlternativeDto[] = [],
  ) {
    super(code, status);
    this.alternatives = alternatives;
  }
}

export function problemHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    const path = req.url.split('?')[0] ?? '/';
    if (err instanceof SlotTakenError) {
      const body = toProblem(err, req.id, t, path);
      return reply
        .status(err.status)
        .type('application/problem+json')
        .send({ ...body, alternatives: err.alternatives });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    const appErr =
      err instanceof AppError
        ? err
        : status >= 400 && status < 500
          ? PlatformErrors.clientError(status)
          : PlatformErrors.internal();
    if (appErr.status >= 500) req.log.error({ err }, 'erro no scheduling');
    return reply.status(appErr.status).type('application/problem+json').send(toProblem(appErr, req.id, t, path));
  });
}

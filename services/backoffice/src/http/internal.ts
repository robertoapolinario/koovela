import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { AppError } from '@koovela/platform-errors';
import { AuditRecordInvalid, validateAuditRecord, type AuditRecordV1 } from '@koovela/platform-audit';
import { GATEWAY_TOKEN_HEADER } from '@koovela/platform-tenancy';
import type { VerifyResult } from '../audit/verify.ts';
import { problemHandler } from './problem.ts';

/**
 * Rota interna do `backoffice` (spec 004, T018; research R2): `POST /v1/internal/backoffice/audit/records`
 * recebe os registros decididos no gateway, que não tem banco: tentativas negadas (REQ-AUD-005) e
 * requisições em sessão de suporte sem ação auditada (REQ-IDN-061). Só a credencial do gateway. O
 * `backoffice` grava no próprio outbox; daí o registro segue o caminho de todos (relay → fila → trilha).
 */
export async function internalRoutes(
  app: FastifyInstance,
  opts: { readonly gatewayToken: () => string | undefined; readonly record: (r: AuditRecordV1) => Promise<void>; readonly verify?: (date: string) => Promise<VerifyResult>; readonly hygiene?: () => Promise<unknown> },
): Promise<void> {
  problemHandler(app);
  app.addHook('onRequest', async (req) => {
    const h = req.headers[GATEWAY_TOKEN_HEADER];
    const got = typeof h === 'string' ? Buffer.from(h) : undefined;
    const t = opts.gatewayToken();
    const want = t ? Buffer.from(t) : undefined;
    if (!got || !want || got.length !== want.length || !timingSafeEqual(got, want)) throw new AppError('platform.unauthorized', 401);
  });
  app.post('/v1/internal/backoffice/audit/records', async (req, reply) => {
    let record: AuditRecordV1;
    try {
      record = validateAuditRecord(req.body as AuditRecordV1);
    } catch (e) {
      if (e instanceof AuditRecordInvalid) throw new AppError('platform.validation_failed', 400, { errors: e.problems.map((p) => ({ pointer: '/body', code: p.slice(0, 120) })) });
      throw e;
    }
    if (record.source_domain !== 'gateway') throw new AppError('platform.validation_failed', 400, { errors: [{ pointer: '/body/source_domain', code: 'gateway_only' }] });
    await opts.record(record);
    return reply.status(202).send();
  });
  // T059: higiene das flags sob demanda (`pnpm koovela flags hygiene`).
  app.post('/v1/internal/backoffice/flags/hygiene', async () => {
    if (!opts.hygiene) throw new AppError('platform.not_found', 404);
    return opts.hygiene();
  });
  // T027: verificação e selo de um dia sob demanda (`pnpm koovela audit verify --date`).
  app.post<{ Params: { date: string } }>('/v1/internal/backoffice/audit/seals/:date/verify', async (req) => {
    if (!opts.verify) throw new AppError('platform.not_found', 404);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.date)) throw new AppError('platform.validation_failed', 400, { errors: [{ pointer: '/path/date', code: 'date' }] });
    return opts.verify(req.params.date);
  });
}

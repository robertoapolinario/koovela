import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { parseWith, problemHandler } from './problem.ts';

/**
 * API interna do `identity` (spec 003, T091): `/v1/internal/identity/*`, só pela rede dos hosts e com
 * a credencial de serviço `IDENTITY_SERVICE_TOKEN`. O gateway não repassa `/v1/internal` da borda.
 */
export interface InternalService {
  preRegister(input: { name: string; phone: string; tenantId: string }): Promise<{ consumer_id: string }>;
}

const body = z.strictObject({ name: z.string().trim().min(1).max(80), phone: z.string().min(8).max(20), tenant_id: z.uuid() });

export async function internalRoutes(app: FastifyInstance, opts: { readonly service: InternalService; readonly token: () => string | undefined }): Promise<void> {
  problemHandler(app);
  app.addHook('onRequest', async (req) => {
    const h = req.headers.authorization;
    const got = typeof h === 'string' && h.startsWith('Bearer ') ? Buffer.from(h.slice(7)) : undefined;
    const t = opts.token();
    const want = t ? Buffer.from(t) : undefined;
    if (!got || !want || got.length !== want.length || !timingSafeEqual(got, want)) throw new AppError('platform.unauthorized', 401);
  });
  app.post('/v1/internal/identity/consumers/pre-register', async (req) => {
    const b = parseWith(body, req.body, '/body');
    return opts.service.preRegister({ name: b.name, phone: b.phone, tenantId: b.tenant_id });
  });
}

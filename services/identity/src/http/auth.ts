import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import type { IssuedSession } from '../sessions/issue.ts';
import { parseWith, problemHandler } from './problem.ts';

/**
 * Rotas públicas de autenticação do consumidor (spec 003, T030; identity.openapi.yaml):
 *   - `POST /v1/auth/otp/request` (202, sempre igual: REQ-IDN-012);
 *   - `POST /v1/auth/otp/verify` (cria ou abre a conta, emite a sessão);
 *   - `GET /v1/auth/otp/{challenge_id}/delivery` (falhas de entrega, para mostrar o suporte);
 *   - `POST /v1/auth/refresh` (apps no corpo; web pelo cookie, que o gateway põe no corpo);
 *   - `POST /v1/webhooks/sms/delivery` (status do provedor, com segredo).
 * O IP do cliente vem do gateway (`X-Koovela-Client-Ip`); a web recebe os tokens
 * em cookie pelo gateway (T019), aqui eles sempre saem no corpo.
 */
export interface AuthService {
  requestOtp(input: { phone: string; name?: string | undefined; turnstileToken?: string | undefined; ip: string }): Promise<{ challenge_id: string; resend_after_seconds: number }>;
  verifyOtp(input: { challengeId: string; code: string; surface: 'consumer_app' | 'consumer_web'; deviceName?: string | undefined; country?: string | undefined; birthDate?: string | undefined }): Promise<IssuedSession & { consumer_id: string; profile_stage: 1 | 2 }>;
  delivery(challengeId: string): Promise<{ delivery_failures: number }>;
  refresh(refreshToken: string): Promise<IssuedSession>;
  deliveryStatus(ref: string, status: 'delivered' | 'failed'): Promise<void>;
}

export interface AuthRoutesOptions {
  readonly service: AuthService;
  /** Segredo do webhook do provedor de SMS; sem ele, o webhook recusa tudo. */
  readonly webhookSecret: () => string | undefined;
  readonly now?: () => Date;
}

export const SUPPORT_AFTER_FAILURES = 3;
const uuid = z.uuid();
const requestBody = z.strictObject({ phone: z.string().min(8).max(20), name: z.string().max(120).optional(), turnstile_token: z.string().max(2048).optional() });
const verifyBody = z.strictObject({
  challenge_id: uuid,
  code: z.string().regex(/^[0-9]{6}$/),
  surface: z.enum(['consumer_app', 'consumer_web']),
  device_name: z.string().max(80).optional(),
  birth_date: z.iso.date().optional(),
});
const refreshBody = z.strictObject({ refresh_token: z.string().min(16).max(256).optional() }).optional();
const webhookBody = z.looseObject({ ref: z.string().min(1).max(64), status: z.string().min(1).max(32) });

const FAILED = new Set(['failed', 'undelivered', 'rejected', 'expired', 'error']);
const DELIVERED = new Set(['delivered', 'success', 'ok']);

/** O gateway define `X-Koovela-Client-Ip` (e descarta o do cliente); o core só é alcançável por ele. */
function clientIp(req: FastifyRequest): string {
  const h = req.headers['x-koovela-client-ip'];
  return (typeof h === 'string' && /^[0-9a-f.:]{3,45}$/i.test(h) ? h : req.ip) || 'unknown';
}

const country = (req: FastifyRequest) => {
  const c = req.headers['cf-ipcountry'];
  return typeof c === 'string' && /^[A-Z]{2}$/.test(c) ? c : undefined;
};

export function authResult(s: IssuedSession, now: Date, extra: Record<string, unknown> = {}) {
  return {
    session_id: s.session_id,
    kind: s.kind,
    access_token: s.access_token,
    refresh_token: s.refresh_token,
    expires_in: s.expires_in,
    refresh_expires_in: s.refresh_expires_in,
    access_expires_at: new Date(now.getTime() + s.expires_in * 1000).toISOString(),
    active_tenant_id: s.active_tenant_id,
    ...extra,
  };
}

export async function authRoutes(app: FastifyInstance, opts: AuthRoutesOptions): Promise<void> {
  problemHandler(app);
  const now = () => opts.now?.() ?? new Date();

  app.post('/v1/auth/otp/request', async (req, reply) => {
    const b = parseWith(requestBody, req.body, '/body');
    const r = await opts.service.requestOtp({ phone: b.phone, name: b.name, turnstileToken: b.turnstile_token, ip: clientIp(req) });
    void reply.status(202).header('cache-control', 'no-store');
    return r;
  });

  app.post('/v1/auth/otp/verify', async (req, reply) => {
    const b = parseWith(verifyBody, req.body, '/body');
    const r = await opts.service.verifyOtp({ challengeId: b.challenge_id, code: b.code, surface: b.surface, deviceName: b.device_name, country: country(req), birthDate: b.birth_date });
    void reply.header('cache-control', 'no-store');
    return authResult(r, now(), { consumer_id: r.consumer_id, profile_stage: r.profile_stage, requires_birth_date: false, tenants: [] });
  });

  app.get<{ Params: { challenge_id: string } }>('/v1/auth/otp/:challenge_id/delivery', async (req, reply) => {
    const id = parseWith(uuid, req.params.challenge_id, '/path/challenge_id');
    const { delivery_failures } = await opts.service.delivery(id);
    void reply.header('cache-control', 'no-store');
    return { delivery_failures, show_support_contact: delivery_failures >= SUPPORT_AFTER_FAILURES };
  });

  app.post('/v1/auth/refresh', async (req, reply) => {
    const b = parseWith(refreshBody, req.body ?? undefined, '/body');
    if (!b?.refresh_token) throw new AppError('identity.refresh_invalid', 401);
    const r = await opts.service.refresh(b.refresh_token);
    void reply.header('cache-control', 'no-store');
    return authResult(r, now());
  });

  app.post('/v1/webhooks/sms/delivery', async (req, reply) => {
    const got = req.headers['x-koovela-webhook-secret'];
    const want = opts.webhookSecret();
    if (typeof got !== 'string' || !want || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) throw new AppError('platform.unauthorized', 401);
    const b = parseWith(webhookBody, req.body, '/body');
    const s = b.status.toLowerCase();
    if (FAILED.has(s) || DELIVERED.has(s)) await opts.service.deliveryStatus(b.ref, FAILED.has(s) ? 'failed' : 'delivered');
    return reply.status(204).send();
  });
}

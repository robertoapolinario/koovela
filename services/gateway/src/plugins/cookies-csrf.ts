import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { AppError } from '@koovela/platform-errors';

/**
 * Cookies da web e CSRF (spec 003, T019; research R5; REQ-IDN-033; REQ-FND-036):
 *   - `kv_at` (access) e `kv_rt` (refresh, só em `/v1/auth/refresh`) com `HttpOnly`, `Secure`,
 *     `SameSite=Lax` e sem `Domain` (escopo do próprio subdomínio);
 *   - `kv_csrf` (legível pelo JS, sem `HttpOnly`) e o cabeçalho `X-Koovela-CSRF` com o mesmo valor
 *     (double submit) em toda escrita autenticada por cookie; sem ele, 403 `identity.csrf_failed`.
 *     Apps usam `Authorization: Bearer` e não passam por aqui;
 *   - nas respostas de login e refresh para a web (origem de um subdomínio web), os tokens saem do
 *     corpo e vão para os cookies; o refresh da web vem do cookie `kv_rt`.
 */
export const ACCESS_COOKIE = 'kv_at';
export const REFRESH_COOKIE = 'kv_rt';
export const CSRF_COOKIE = 'kv_csrf';
export const CSRF_HEADER = 'x-koovela-csrf';
export const REFRESH_PATH = '/v1/auth/refresh';

export interface CookiesCsrfOptions {
  /** Origens da web (CORS canônico): só elas recebem tokens em cookie. */
  readonly webOrigins: ReadonlySet<string>;
  /** Rotas cuja resposta traz tokens (login, OTP, MFA, refresh, troca de tenant). */
  readonly tokenRoutes?: readonly string[];
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const DEFAULT_TOKEN_ROUTES = ['/v1/auth/otp/verify', '/v1/auth/staff/mfa', '/v1/auth/staff/mfa/totp/confirm', '/v1/auth/passkey/verify', '/v1/auth/refresh', '/v1/auth/switch-tenant', '/v1/auth/step-up'];

export function cookieOf(req: FastifyRequest, name: string): string | undefined {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie ?? '');
  return m?.[1] ? decodeURIComponent(m[1]) : undefined;
}

const cookie = (name: string, value: string, attrs: { path?: string; maxAge: number; httpOnly: boolean; domain?: string | undefined }) =>
  `${name}=${encodeURIComponent(value)}; Path=${attrs.path ?? '/'}; Max-Age=${attrs.maxAge}; Secure; SameSite=Lax${attrs.domain ? `; Domain=${attrs.domain}` : ''}${attrs.httpOnly ? '; HttpOnly' : ''}`;

/**
 * Domínio do `kv_csrf`: o apex da API (`api.koovela.com` ou `api-stg.koovela.com` → `koovela.com`),
 * para o JS da web (outro subdomínio) ler o valor e devolvê-lo no cabeçalho. Os tokens continuam sem `Domain`.
 */
export function csrfDomainOf(host: string | undefined): string | undefined {
  const h = (host ?? '').split(':')[0] ?? '';
  if (h.startsWith('api-stg.') && h.split('.').length >= 3) return h.slice(8);
  return h.startsWith('api.') && h.split('.').length >= 3 ? h.slice(4) : undefined;
}

export function sessionCookies(tokens: { readonly access_token: string; readonly refresh_token: string; readonly expires_in: number }, refreshMaxAge: number, csrfDomain?: string): string[] {
  return [
    cookie(ACCESS_COOKIE, tokens.access_token, { maxAge: tokens.expires_in, httpOnly: true }),
    cookie(REFRESH_COOKIE, tokens.refresh_token, { path: REFRESH_PATH, maxAge: refreshMaxAge, httpOnly: true }),
    cookie(CSRF_COOKIE, randomBytes(24).toString('base64url'), { maxAge: refreshMaxAge, httpOnly: false, domain: csrfDomain }),
    ...(csrfDomain ? [cookie(CSRF_COOKIE, '', { maxAge: 0, httpOnly: false })] : []),
  ];
}

export function clearSessionCookies(): string[] {
  return [cookie(ACCESS_COOKIE, '', { maxAge: 0, httpOnly: true }), cookie(REFRESH_COOKIE, '', { path: REFRESH_PATH, maxAge: 0, httpOnly: true }), cookie(CSRF_COOKIE, '', { maxAge: 0, httpOnly: false })];
}

const sameValue = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const isWeb = (req: FastifyRequest, origins: ReadonlySet<string>) => typeof req.headers.origin === 'string' && origins.has(req.headers.origin);

export const cookiesCsrfPlugin = fp(
  async (app: FastifyInstance, opts: CookiesCsrfOptions) => {
    const tokenRoutes = new Set(opts.tokenRoutes ?? DEFAULT_TOKEN_ROUTES);

    app.addHook('onRequest', async (req) => {
      const byCookie = !req.headers.authorization && cookieOf(req, ACCESS_COOKIE) !== undefined;
      const refreshByCookie = req.url.split('?')[0] === REFRESH_PATH && cookieOf(req, REFRESH_COOKIE) !== undefined;
      if (!UNSAFE.has(req.method) || !(byCookie || refreshByCookie)) return;
      const header = req.headers[CSRF_HEADER];
      const expected = cookieOf(req, CSRF_COOKIE);
      if (typeof header !== 'string' || !expected || !sameValue(header, expected)) throw new AppError('identity.csrf_failed', 403);
    });

    // Refresh da web: o token vem do cookie (o corpo do cliente web não o conhece).
    app.addHook('preValidation', async (req) => {
      if (req.url.split('?')[0] !== REFRESH_PATH || !isWeb(req, opts.webOrigins)) return;
      const rt = cookieOf(req, REFRESH_COOKIE);
      if (rt) req.body = { ...((req.body as object | undefined) ?? {}), refresh_token: rt };
    });

    app.addHook('onSend', async (req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
      if (!tokenRoutes.has(req.url.split('?')[0] ?? '') || !isWeb(req, opts.webOrigins) || reply.statusCode >= 300 || typeof payload !== 'string') return payload;
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(payload) as Record<string, unknown>;
      } catch {
        return payload;
      }
      if (typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string') return payload;
      const refreshMaxAge = typeof body.refresh_expires_in === 'number' ? body.refresh_expires_in : 30 * 86_400;
      void reply.header('set-cookie', sessionCookies({ access_token: body.access_token, refresh_token: body.refresh_token, expires_in: Number(body.expires_in ?? 900) }, refreshMaxAge, csrfDomainOf(req.headers.host)));
      const { access_token: _a, refresh_token: _r, ...rest } = body;
      return JSON.stringify(rest);
    });
  },
  { name: 'koovela-cookies-csrf', fastify: '5.x' },
);

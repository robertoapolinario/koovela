import { createPublicKey, verify as verifySignature, type JsonWebKey } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '@koovela/platform-errors';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import type { Authorize } from './authz.ts';

/**
 * Cloudflare Access na API de operação (spec 002, T071; research R12; REQ-TEN-052; REQ-FND-034).
 *
 * Até a spec 003, `/v1/admin/tenancy/*` só passa com o JWT do Cloudflare Access
 * (`Cf-Access-Jwt-Assertion`) da aplicação de operação, cuja política no Access exige MFA e o grupo
 * SRE. O gateway confere a assinatura RS256 com as chaves públicas do time
 * (`https://<time>/cdn-cgi/access/certs`), o emissor, a audiência (AUD da aplicação) e a validade.
 * Se `CF_ACCESS_SRE_GROUP` estiver definido, exige também o grupo na claim `groups`.
 *
 * Passou: repassa ao `core` com a credencial de serviço, o operador (`sub` do Access: id técnico,
 * nunca o e-mail) e o IP do cliente (`Cf-Connecting-Ip`). O `Authorization` do cliente nunca segue.
 * Sem JWT, ou inválido: 403 `platform.access_denied`. Em `local`/`test` sem o Access configurado, o
 * operador vem de `X-Koovela-Dev-Operator` (só para o ambiente de desenvolvimento).
 */
export interface AccessClaims {
  readonly sub: string;
  readonly groups?: readonly string[];
}

export interface CfAccessOptions {
  /** `<time>.cloudflareaccess.com`. */
  readonly teamDomain: string;
  /** AUD da aplicação de operação no Access. */
  readonly audience: string;
  readonly requiredGroup?: string | undefined;
  /** Testes: chaves públicas (senão, busca no time, com cache de 10 min). */
  readonly jwks?: () => Promise<{ keys: (JsonWebKey & { kid?: string })[] }>;
  readonly now?: () => number;
}

export const accessDenied = (): AppError => new AppError('platform.access_denied', 403);

const b64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const SKEW_SECONDS = 60;

function jwksFetcher(teamDomain: string): () => Promise<{ keys: (JsonWebKey & { kid?: string })[] }> {
  let cached: { at: number; value: { keys: (JsonWebKey & { kid?: string })[] } } | undefined;
  return async () => {
    if (cached && Date.now() - cached.at < 600_000) return cached.value;
    const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
    if (!res.ok) throw accessDenied();
    cached = { at: Date.now(), value: (await res.json()) as { keys: (JsonWebKey & { kid?: string })[] } };
    return cached.value;
  };
}

export function accessVerifier(opts: CfAccessOptions): (token: string) => Promise<AccessClaims> {
  const jwks = opts.jwks ?? jwksFetcher(opts.teamDomain);
  const now = opts.now ?? (() => Date.now());
  return async (token) => {
    const parts = token.split('.');
    if (parts.length !== 3) throw accessDenied();
    const [h, p, s] = parts as [string, string, string];
    let header: { alg?: string; kid?: string };
    let claims: { iss?: string; aud?: string | string[]; exp?: number; nbf?: number; sub?: string; groups?: unknown };
    try {
      header = JSON.parse(b64url(h).toString('utf8'));
      claims = JSON.parse(b64url(p).toString('utf8'));
    } catch {
      throw accessDenied();
    }
    if (header.alg !== 'RS256') throw accessDenied();
    const jwk = (await jwks()).keys.find((k) => k.kid === header.kid);
    if (!jwk) throw accessDenied();
    const ok = verifySignature('RSA-SHA256', Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: 'jwk' }), b64url(s));
    if (!ok) throw accessDenied();
    const t = now() / 1000;
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== `https://${opts.teamDomain}` || !aud.includes(opts.audience)) throw accessDenied();
    if (typeof claims.exp !== 'number' || claims.exp + SKEW_SECONDS < t || (typeof claims.nbf === 'number' && claims.nbf - SKEW_SECONDS > t)) throw accessDenied();
    if (typeof claims.sub !== 'string' || !/^[a-z0-9][a-z0-9._:-]{0,63}$/i.test(claims.sub)) throw accessDenied();
    const groups = Array.isArray(claims.groups) ? claims.groups.filter((g): g is string => typeof g === 'string') : undefined;
    if (opts.requiredGroup && !groups?.includes(opts.requiredGroup)) throw accessDenied();
    return { sub: claims.sub, ...(groups ? { groups } : {}) };
  };
}

export interface AdminProxyOptions {
  readonly coreUrl: string;
  readonly serviceToken: string | undefined;
  /** Sem Access configurado: só `local`/`test` aceitam o operador de desenvolvimento. */
  readonly access: CfAccessOptions | undefined;
  readonly env: 'local' | 'test' | 'staging' | 'production';
  /** Testes: o `fetch` até o core. */
  readonly fetch?: typeof fetch;
  /**
   * Spec 003 (T068; REQ-TEN-052): além do Cloudflare Access, a credencial da Gestão com a permissão
   * da matriz (`ops.tenancy.*`, só SRE). O ator segue ao core com a credencial do gateway.
   */
  readonly authorize?: Authorize;
  readonly gatewayToken?: string | undefined;
}

const FORWARD = ['content-type', 'idempotency-key', 'accept'] as const;

/** `/v1/admin/tenancy/*` → core, atrás do Cloudflare Access. */
export function adminProxy(app: FastifyInstance, opts: AdminProxyOptions): void {
  const verify = opts.access ? accessVerifier(opts.access) : undefined;
  const doFetch = opts.fetch ?? fetch;
  const devMode = !verify && (opts.env === 'local' || opts.env === 'test');

  const operatorOf = async (req: FastifyRequest): Promise<string> => {
    if (verify) {
      const token = req.headers['cf-access-jwt-assertion'];
      if (typeof token !== 'string' || token.length === 0) throw accessDenied();
      return (await verify(token)).sub;
    }
    const dev = req.headers['x-koovela-dev-operator'];
    if (devMode && typeof dev === 'string' && /^[a-z0-9][a-z0-9._:-]{0,63}$/i.test(dev)) return dev;
    throw accessDenied(); // staging/produção sem Access configurado: fechado
  };

  app.route({
    method: ['GET', 'POST'],
    url: '/v1/admin/tenancy/*',
    handler: async (req, reply) => {
      const operator = await operatorOf(req);
      if (opts.authorize) await opts.authorize(req);
      if (!opts.serviceToken) throw new AppError('platform.dependency_unavailable', 503, { vars: { dependency: 'core' } });
      const headers: Record<string, string> = {
        authorization: `Bearer ${opts.serviceToken}`,
        'x-koovela-operator': operator,
        'x-koovela-client-ip': String(req.headers['cf-connecting-ip'] ?? req.ip),
        'x-request-id': req.id,
        [CORRELATION_HEADER]: currentContext()?.correlation_id ?? req.id,
        ...(opts.gatewayToken ? { [GATEWAY_TOKEN_HEADER]: opts.gatewayToken } : {}),
        ...(req.actor ? { [ACTOR_HEADER]: encodeActor(req.actor) } : {}),
      };
      for (const h of FORWARD) {
        const v = req.headers[h];
        if (typeof v === 'string') headers[h] = v;
      }
      const res = await doFetch(new URL(req.url, opts.coreUrl), {
        method: req.method,
        headers,
        ...(req.method === 'POST' ? { body: JSON.stringify(req.body ?? {}) } : {}),
      });
      const type = res.headers.get('content-type') ?? 'application/json';
      return reply.status(res.status).type(type).send(Buffer.from(await res.arrayBuffer()));
    },
  });
}

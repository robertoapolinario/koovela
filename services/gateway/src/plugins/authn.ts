import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { JWK } from 'jose';
import { AppError } from '@koovela/platform-errors';
import { verifyAccess } from '@koovela/platform-authz';
import { runWithActor, type ActorContext } from '@koovela/platform-tenancy';

/**
 * Autenticação no gateway (spec 003, T016; research R5/R6; REQ-IDN-041):
 *   - credencial: `Authorization: Bearer` (apps) ou cookie `kv_at` (web, HttpOnly);
 *   - JWT Ed25519 validado pelo JWKS do `identity`, em cache (nova busca só para `kid` novo, no
 *     máximo a cada 30 s);
 *   - sessão revogada (`sess:revoked:{sid}` no Redis) → 401 na requisição seguinte (REQ-IDN-032);
 *   - o ator vai para `request.actor` e para o contexto (`runWithActor`). Sem credencial, a requisição
 *     segue anônima e a autorização decide (ações `public.*`).
 */
export const ACCESS_COOKIE = 'kv_at';

export interface AuthnOptions {
  /** JWKS do `identity` (`GET /v1/internal/identity/jwks` no core, pela rede interna). */
  readonly jwks: () => Promise<{ readonly keys: readonly (JWK & { kid?: string })[] }>;
  readonly revoked: { exists(key: string): Promise<number> };
  readonly now?: () => Date;
  /** Intervalo mínimo entre buscas do JWKS por `kid` desconhecido (contra inundação do core). */
  readonly refetchIntervalMs?: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    actor: ActorContext | null;
  }
}

const invalid = () => new AppError('identity.token_invalid', 401);

function credentialOf(req: FastifyRequest): string | undefined {
  const h = req.headers.authorization;
  if (typeof h === 'string' && h.startsWith('Bearer ')) return h.slice(7).trim();
  const cookie = req.headers.cookie;
  if (typeof cookie === 'string') {
    const m = new RegExp(`(?:^|;\\s*)${ACCESS_COOKIE}=([^;]+)`).exec(cookie);
    if (m?.[1]) return decodeURIComponent(m[1]);
  }
  return undefined;
}

export const authnPlugin = fp(
  async (app: FastifyInstance, opts: AuthnOptions) => {
    let keys = new Map<string, JWK>();
    let fetchedAt = 0;
    const refresh = async () => {
      fetchedAt = Date.now();
      keys = new Map((await opts.jwks()).keys.filter((k) => k.kid).map((k) => [k.kid as string, k as JWK]));
    };
    const resolve = async (kid: string | undefined) => {
      if (!kid) return undefined;
      if (!keys.has(kid) && Date.now() - fetchedAt >= (opts.refetchIntervalMs ?? 30_000)) await refresh().catch(() => undefined);
      return keys.get(kid);
    };

    app.decorateRequest('actor', null);
    app.addHook('onRequest', async (req) => {
      const token = credentialOf(req);
      if (!token) return;
      let claims;
      try {
        claims = await verifyAccess(token, resolve, opts.now?.());
      } catch {
        throw invalid();
      }
      if ((await opts.revoked.exists(`sess:revoked:${claims.sid}`)) > 0) throw new AppError('identity.session_revoked', 401);
      req.actor = {
        kind: claims.kind,
        subject_id: claims.sub,
        session_id: claims.sid,
        auth_time: claims.auth_time,
        ...(claims.tid ? { tenant_id: claims.tid } : {}),
        ...(claims.ss_id ? { support_session_id: claims.ss_id } : {}),
      };
    });
    // O ator também no contexto assíncrono do handler.
    app.addHook('preHandler', (req, _reply, done) => {
      if (req.actor) runWithActor(req.actor, done);
      else done();
    });
  },
  { name: 'koovela-authn', fastify: '5.x' },
);

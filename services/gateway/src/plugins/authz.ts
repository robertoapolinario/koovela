import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { actionFor, authzCacheParts, can, matrix, MATRIX_VERSION, type AuthzContext } from '@koovela/platform-authz';
import { AppError } from '@koovela/platform-errors';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, globalKey, type ActorContext } from '@koovela/platform-tenancy';

/**
 * Autorização na borda (spec 003, T043/T045; REQ-IDN-050..056, 022, 080):
 *   - a ação vem do `x-koovela-action` da rota no contrato (índice gerado pelo `rbac:generate`);
 *     rota fora do contrato → 404; ação `internal` nunca passa pela borda (404);
 *   - ação não pública sem credencial → 401;
 *   - contexto do ator (papéis, filiais, permissões concedidas, sessão de suporte) pedido ao
 *     `identity` e guardado no Redis por 60 s (`authz:{tipo}:{sujeito}:{tenant}`);
 *   - `can()` da matriz: 403 `authz.forbidden` (404 quando o recurso não é visível);
 *   - ação `sensitive`: autenticação há no máximo 5 min, senão 403 `identity.step_up_required`;
 *   - ação `audit`: registro privilegiado no `identity`, permitido ou negado, antes de repassar; se o
 *     registro falhar, a ação não acontece (503);
 *   - sessão de suporte: toda requisição vira registro privilegiado; em tenant suspenso, só leitura;
 *   - negação vai para o log com a versão da matriz, sem dado pessoal.
 * A decisão fina por recurso (filial, dono) é do domínio, com o mesmo `can()`.
 */
export const STEP_UP_SECONDS = 5 * 60;
export const AUTHZ_CACHE_SECONDS = 60;

export interface AuthzDeps {
  context(actor: ActorContext): Promise<AuthzContext>;
  record(actor: ActorContext, entry: { action: string; result: 'allowed' | 'denied'; ip: string; request_id: string; profile: string }): Promise<void>;
  readonly now?: () => number;
}

export type Authorize = (req: FastifyRequest) => Promise<void>;

export function authorizer(deps: AuthzDeps): Authorize {
  const now = () => deps.now?.() ?? Date.now();
  return async (req) => {
    const action = actionFor(req.method, req.url);
    const rule = action ? matrix.actions[action] : undefined;
    if (!action || !rule || rule.scope === 'internal') throw new AppError('platform.not_found', 404);
    if (rule.scope === 'public') return;
    const actor = req.actor;
    if (!actor) throw new AppError('platform.unauthorized', 401);
    const ctx = await deps.context(actor);
    const decision = can(matrix, ctx, action, ctx.tenant_id ? { tenant_id: ctx.tenant_id } : {});
    const allowed = decision === 'allow';
    // Sessão de suporte em tenant suspenso: só leitura (REQ-IDN-063; data-model.md `support_session.read_only`).
    const blockedWrite = allowed && ctx.read_only === true && req.method !== 'GET' && req.method !== 'HEAD';
    const profile = ctx.roles.map((r) => r.role).join(',').slice(0, 32) || 'none';
    // Toda requisição em sessão de suporte é registrada (REQ-IDN-061), além das ações `audit`.
    if (rule.audit_category || actor.kind === 'support') {
      try {
        await deps.record(actor, { action, result: allowed && !blockedWrite ? 'allowed' : 'denied', ip: String(req.headers['cf-connecting-ip'] ?? req.ip), request_id: req.id, profile });
      } catch {
        throw new AppError('platform.dependency_unavailable', 503, { vars: { dependency: 'identity' } });
      }
    }
    if (!allowed) {
      req.log.info({ msg: 'authz.denied', action, decision, matrix_version: MATRIX_VERSION, actor_kind: actor.kind }, 'acesso negado');
      throw decision === 'not_found' ? new AppError('platform.not_found', 404) : new AppError('authz.forbidden', 403);
    }
    if (blockedWrite) throw new AppError('authz.read_only', 403);
    if (rule.sensitive && now() / 1000 - actor.auth_time > STEP_UP_SECONDS) throw new AppError('identity.step_up_required', 403);
  };
}

/** Dependências reais: `identity` no core pela rede interna, com cache no Redis. */
export function coreAuthzDeps(opts: { readonly coreUrl: string; readonly gatewayToken: string | undefined; readonly redis?: Pick<Redis, 'get' | 'set'>; readonly fetch?: typeof fetch }): AuthzDeps {
  const f = opts.fetch ?? fetch;
  const headers = (actor: ActorContext, extra: Record<string, string> = {}) => ({
    ...(opts.gatewayToken ? { [GATEWAY_TOKEN_HEADER]: opts.gatewayToken } : {}),
    [ACTOR_HEADER]: encodeActor(actor),
    ...extra,
  });
  return {
    async context(actor) {
      const parts = authzCacheParts(actor.kind, actor.subject_id, actor.tenant_id, actor.support_session_id);
      const cached = opts.redis ? await opts.redis.get(globalKey(...parts)).catch(() => null) : null;
      if (cached) return JSON.parse(cached) as AuthzContext;
      const res = await f(new URL('/v1/internal/identity/authz-context', opts.coreUrl), { headers: headers(actor) });
      if (!res.ok) throw new AppError('platform.dependency_unavailable', 503, { vars: { dependency: 'identity' } });
      const ctx = (await res.json()) as AuthzContext;
      await opts.redis?.set(globalKey(...parts), JSON.stringify(ctx), 'EX', AUTHZ_CACHE_SECONDS).catch(() => undefined);
      return ctx;
    },
    async record(actor, entry) {
      const res = await f(new URL('/v1/internal/identity/privileged-actions', opts.coreUrl), {
        method: 'POST',
        headers: headers(actor, { 'content-type': 'application/json', [CORRELATION_HEADER]: entry.request_id }),
        body: JSON.stringify(entry),
      });
      if (res.status !== 201) throw new Error(`registro privilegiado recusado (${res.status})`);
    },
  };
}

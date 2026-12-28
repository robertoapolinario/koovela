import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { actionFor, authzCacheParts, can, matrix, MATRIX_VERSION, type AuthzContext } from '@koovela/platform-authz';
import type { AuditProfile, AuditRecordV1 } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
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
 *   - trilha de auditoria (spec 004, T018; REQ-AUD-001/005): a ação permitida com `audit_category` é
 *     registrada pelo domínio, na transação da ação; o gateway registra o que só ele decide — a
 *     tentativa NEGADA de ação auditada e toda requisição em sessão de suporte que não seja ação
 *     auditada permitida (REQ-IDN-061) — no `backoffice` (`POST /v1/internal/backoffice/audit/records`),
 *     antes de responder; se o registro falhar, a ação não acontece (503);
 *   - sessão de suporte em tenant suspenso: só leitura;
 *   - negação vai para o log com a versão da matriz, sem dado pessoal.
 * A decisão fina por recurso (filial, dono) é do domínio, com o mesmo `can()`.
 */
export const STEP_UP_SECONDS = 5 * 60;
export const AUTHZ_CACHE_SECONDS = 60;

export interface AuthzDeps {
  context(actor: ActorContext): Promise<AuthzContext>;
  /** Registro de auditoria decidido no gateway (formato audit-record.v1, `source_domain: gateway`). */
  record(record: AuditRecordV1): Promise<void>;
  readonly now?: () => number;
}

const PROFILES: readonly AuditProfile[] = ['owner', 'manager', 'receptionist', 'professional', 'support', 'finance_ops', 'growth', 'sre', 'consumer'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Registro da decisão tomada na borda (spec 004, T018). */
export function gatewayRecord(input: {
  readonly action: string;
  readonly category: AuditRecordV1['category'];
  readonly result: 'allowed' | 'denied';
  readonly actor: ActorContext;
  readonly ctx: AuthzContext;
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string | undefined;
  readonly now: number;
}): AuditRecordV1 {
  const role = input.ctx.roles.map((r) => r.role as string).find((r) => (PROFILES as readonly string[]).includes(r)) as AuditProfile | undefined;
  const requestId = UUID.test(input.requestId) ? input.requestId : newId();
  const support = input.actor.kind === 'support';
  return {
    audit_id: newId(),
    occurred_at: new Date(input.now).toISOString(),
    category: input.category,
    action: input.action,
    result: input.result,
    // Em sessão de suporte, o ator é a conta do agente; o sujeito da credencial é a sessão.
    actor: { id: support ? input.ctx.subject_id : input.actor.subject_id, profile: support ? 'support' : (role ?? 'none') },
    tenant_id: input.actor.tenant_id ?? input.ctx.tenant_id ?? null,
    support_session_id: support ? (input.actor.support_session_id ?? input.actor.subject_id) : null,
    target: null,
    justification: null,
    ip: input.ip.slice(0, 45),
    request_id: requestId,
    correlation_id: input.correlationId && UUID.test(input.correlationId) ? input.correlationId : requestId,
    source_domain: 'gateway',
  };
}

export type Authorize = (req: FastifyRequest) => Promise<void>;

declare module 'fastify' {
  interface FastifyRequest {
    authzRoles?: readonly string[];
    /** Filiais do escopo no tenant ativo; `null` = rede inteira (spec 005). */
    authzBranchScope?: readonly string[] | null;
    /** Permissões concedidas pelo Proprietário no tenant ativo (003). */
    authzGrants?: readonly string[];
    /** Pessoa da conta de equipe (003). */
    authzPersonId?: string;
  }
}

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
    const res = ctx.tenant_id ? { tenant_id: ctx.tenant_id } : {};
    const decision = can(matrix, ctx, action, res);
    // Papéis decididos aqui seguem para o core (recorte por perfil da trilha, spec 004).
    req.authzRoles = ctx.roles.map((r) => r.role);
    // No contexto da equipe, `subject_id` é a pessoa; no ator, é a conta.
    if (actor.kind === 'staff') req.authzPersonId = ctx.subject_id;
    const tenantRoles = ctx.roles.filter((r) => !r.tenant_id || r.tenant_id === ctx.tenant_id);
    req.authzGrants = [...new Set(tenantRoles.flatMap((r) => r.grants ?? []))];
    const granting = tenantRoles.filter((r) => can(matrix, { ...ctx, roles: [r] }, action, res) === 'allow');
    // `professional` carrega `branch_scope: null` por ser escopo próprio (self), não rede inteira;
    // quando concede sozinho sem papel com lista de filiais, mantém `null` como os domínios esperam.
    const scoped = granting.filter((r) => Array.isArray(r.branch_scope));
    const wholeNetwork = granting.some((r) => !r.branch_scope && r.role !== 'professional');
    req.authzBranchScope = wholeNetwork || scoped.length === 0 ? null : [...new Set(scoped.flatMap((r) => r.branch_scope ?? []))];
    const allowed = decision === 'allow';
    // Sessão de suporte em tenant suspenso: só leitura (REQ-IDN-063; data-model.md `support_session.read_only`).
    const blockedWrite = allowed && ctx.read_only === true && req.method !== 'GET' && req.method !== 'HEAD';
    const passes = allowed && !blockedWrite;
    // Negada de ação auditada e toda requisição em sessão de suporte que o domínio não vai registrar.
    const gatewayRecords = rule.audit_category ? !passes : actor.kind === 'support';
    if (gatewayRecords) {
      const header = req.headers[CORRELATION_HEADER];
      const record = gatewayRecord({
        action,
        category: rule.audit_category ?? 'support',
        result: passes ? 'allowed' : 'denied',
        actor,
        ctx,
        ip: String(req.headers['cf-connecting-ip'] ?? req.ip),
        requestId: req.id,
        correlationId: typeof header === 'string' ? header : undefined,
        now: now(),
      });
      try {
        await deps.record(record);
      } catch {
        throw new AppError('platform.dependency_unavailable', 503, { vars: { dependency: 'backoffice' } });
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

/** Dependências reais: `identity` (contexto) e `backoffice` (trilha) no core pela rede interna, com cache no Redis. */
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
    async record(record) {
      const res = await f(new URL('/v1/internal/backoffice/audit/records', opts.coreUrl), {
        method: 'POST',
        headers: { ...(opts.gatewayToken ? { [GATEWAY_TOKEN_HEADER]: opts.gatewayToken } : {}), 'content-type': 'application/json', [CORRELATION_HEADER]: record.correlation_id },
        body: JSON.stringify(record),
      });
      if (res.status !== 202) throw new Error(`registro de auditoria recusado (${res.status})`);
    },
  };
}

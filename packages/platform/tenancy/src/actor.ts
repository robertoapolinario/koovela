import { AsyncLocalStorage } from 'node:async_hooks';
import { timingSafeEqual } from 'node:crypto';

/**
 * Contexto do ator (spec 003, T016; research R6; REQ-IDN-041): quem faz a requisição, resolvido uma
 * vez no gateway a partir do access token e repassado ao `core` em `X-Koovela-Actor` (só pela rede
 * interna, junto com a credencial de serviço do gateway). Nunca vem do cliente.
 */
export type ActorKind = 'consumer' | 'staff' | 'platform_admin' | 'support';

export interface ActorContext {
  readonly kind: ActorKind;
  /** `consumer_id`, `account_id` ou, para suporte, o `support_session_id`. */
  readonly subject_id: string;
  readonly session_id: string;
  /** Tenant ativo da credencial (equipe e suporte). */
  readonly tenant_id?: string | undefined;
  readonly support_session_id?: string | undefined;
  /** Segundos desde a época: última autenticação (reautenticação ≤ 5 min). */
  readonly auth_time: number;
}

export const ACTOR_HEADER = 'x-koovela-actor';
/** Credencial de serviço do gateway (`GATEWAY_SERVICE_TOKEN`): só com ela o `core` aceita `X-Koovela-Actor`. */
export const GATEWAY_TOKEN_HEADER = 'x-koovela-gateway-token';
const KINDS: readonly string[] = ['consumer', 'staff', 'platform_admin', 'support'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const store = new AsyncLocalStorage<ActorContext>();

export const runWithActor = <T>(actor: ActorContext, fn: () => T): T => store.run(actor, fn);
export const currentActor = (): ActorContext | undefined => store.getStore();

export const encodeActor = (a: ActorContext): string => Buffer.from(JSON.stringify(a), 'utf8').toString('base64url');

/**
 * Ator repassado pelo gateway: só vale com a credencial de serviço do gateway (comparação em tempo
 * constante). Sem credencial configurada, nenhum ator é aceito.
 */
export function trustedActor(headers: Readonly<Record<string, unknown>>, gatewayToken: string | undefined): ActorContext | undefined {
  const got = headers[GATEWAY_TOKEN_HEADER];
  if (!gatewayToken || typeof got !== 'string' || got.length !== gatewayToken.length) return undefined;
  if (!timingSafeEqual(Buffer.from(got), Buffer.from(gatewayToken))) return undefined;
  return decodeActor(headers[ACTOR_HEADER]);
}

/** Papéis do ator já decididos pela autorização na borda (spec 004: recorte da trilha por perfil). */
export const ROLES_HEADER = 'x-koovela-roles';
/** Filiais do escopo (Gerente e Recepção) repassadas pelo gateway; ausente = rede inteira (spec 005, REQ-NEG-070). */
export const BRANCH_SCOPE_HEADER = 'x-koovela-branch-scope';

/** Permissões que o Proprietário concedeu ao Gerente (003, `tenant_membership.grants`), repassadas pelo gateway. */
export const GRANTS_HEADER = 'x-koovela-grants';

/** Permissões concedidas; sem a credencial do gateway, nenhuma. */
export function trustedGrants(headers: Readonly<Record<string, unknown>>, gatewayToken: string | undefined): string[] {
  const got = headers[GATEWAY_TOKEN_HEADER];
  if (!gatewayToken || typeof got !== 'string' || got.length !== gatewayToken.length) return [];
  if (!timingSafeEqual(Buffer.from(got), Buffer.from(gatewayToken))) return [];
  const raw = headers[GRANTS_HEADER];
  return typeof raw === 'string' ? raw.split(',').map((g) => g.trim()).filter((g) => /^[a-z_.]{3,60}$/.test(g)) : [];
}

/** Pessoa (003, `identity_person`) da conta de equipe, resolvida no gateway: é ela que os avisos e a equipe conhecem. */
export const PERSON_HEADER = 'x-koovela-person';

/** Pessoa do ator; sem a credencial do gateway, nenhuma. */
export function trustedPerson(headers: Readonly<Record<string, unknown>>, gatewayToken: string | undefined): string | undefined {
  const got = headers[GATEWAY_TOKEN_HEADER];
  if (!gatewayToken || typeof got !== 'string' || got.length !== gatewayToken.length) return undefined;
  if (!timingSafeEqual(Buffer.from(got), Buffer.from(gatewayToken))) return undefined;
  const raw = headers[PERSON_HEADER];
  return typeof raw === 'string' && UUID.test(raw) ? raw : undefined;
}

/** Papéis repassados pelo gateway; sem a credencial do gateway, nenhum. */
export function trustedRoles(headers: Readonly<Record<string, unknown>>, gatewayToken: string | undefined): string[] {
  const got = headers[GATEWAY_TOKEN_HEADER];
  if (!gatewayToken || typeof got !== 'string' || got.length !== gatewayToken.length) return [];
  if (!timingSafeEqual(Buffer.from(got), Buffer.from(gatewayToken))) return [];
  const raw = headers[ROLES_HEADER];
  return typeof raw === 'string' ? raw.split(',').map((r) => r.trim()).filter((r) => /^[a-z_]{2,20}$/.test(r)) : [];
}

/**
 * Filiais que a credencial alcança no tenant ativo (spec 005): `null` = rede inteira (Proprietário,
 * Colaborador ou algum papel sem escopo de filial); lista = só essas filiais. Sem a credencial do
 * gateway, lista vazia (nada).
 */
export function trustedBranchScope(headers: Readonly<Record<string, unknown>>, gatewayToken: string | undefined): string[] | null {
  const got = headers[GATEWAY_TOKEN_HEADER];
  if (!gatewayToken || typeof got !== 'string' || got.length !== gatewayToken.length) return [];
  if (!timingSafeEqual(Buffer.from(got), Buffer.from(gatewayToken))) return [];
  const raw = headers[BRANCH_SCOPE_HEADER];
  if (typeof raw !== 'string') return null;
  return raw.split(',').map((x) => x.trim()).filter((x) => /^[0-9a-f-]{36}$/i.test(x));
}

/**
 * Tenant decidido no gateway (spec 003, T060; REQ-IDN-040): `X-Tenant-Id` só vale junto com a
 * credencial do gateway; sem ela, nenhum tenant entra pelo cabeçalho.
 */
export function trustedTenant(headers: Readonly<Record<string, unknown>>, gatewayToken: string | undefined): string | undefined {
  const got = headers[GATEWAY_TOKEN_HEADER];
  if (!gatewayToken || typeof got !== 'string' || got.length !== gatewayToken.length) return undefined;
  if (!timingSafeEqual(Buffer.from(got), Buffer.from(gatewayToken))) return undefined;
  const t = headers['x-tenant-id'];
  return typeof t === 'string' && UUID.test(t) ? t.toLowerCase() : undefined;
}

/** Lê o cabeçalho; qualquer coisa fora do formato é descartada (`undefined`). */
export function decodeActor(raw: unknown): ActorContext | undefined {
  if (typeof raw !== 'string' || raw.length > 1024) return undefined;
  try {
    const a = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Record<string, unknown>;
    const ok =
      KINDS.includes(a.kind as string) &&
      typeof a.subject_id === 'string' &&
      UUID.test(a.subject_id) &&
      typeof a.session_id === 'string' &&
      UUID.test(a.session_id) &&
      typeof a.auth_time === 'number' &&
      (a.tenant_id === undefined || (typeof a.tenant_id === 'string' && UUID.test(a.tenant_id))) &&
      (a.support_session_id === undefined || (typeof a.support_session_id === 'string' && UUID.test(a.support_session_id)));
    return ok ? (a as unknown as ActorContext) : undefined;
  } catch {
    return undefined;
  }
}

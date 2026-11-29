import { AppError } from '@koovela/platform-errors';
import { requireTenant } from './context.ts';

/**
 * Gating de requisição por estado do tenant (spec 002, T055; research R6; REQ-TEN-045; tabela de
 * gating do data-model §3). O estado vem do registro (`koovela_platform.tenancy_tenant`) por uma
 * fonte injetada, com cache Redis `t:{tenant_id}:state` (TTL 30 s) invalidado pelos eventos de
 * estado (T063). Fora de `active`, ou `migration_pending` com atraso acima de 1 versão, recusa com
 * Problem Details de `code` estável por estado.
 */
export type GateTenantState = 'provisioning' | 'active' | 'migration_pending' | 'suspended' | 'archived' | 'provisioning_failed';

export interface TenantGateState {
  readonly state: GateTenantState;
  /** Versões de atraso do tenant em relação ao código, no domínio mais atrasado. */
  readonly lag: number;
}

export const GATING: Readonly<Record<GateTenantState, { readonly code: string; readonly status: number } | null>> = {
  active: null,
  migration_pending: { code: 'tenancy.version_lag', status: 503 },
  provisioning: { code: 'tenancy.tenant_provisioning', status: 503 },
  provisioning_failed: { code: 'tenancy.tenant_unavailable', status: 503 },
  suspended: { code: 'tenancy.tenant_suspended', status: 403 },
  archived: { code: 'tenancy.tenant_archived', status: 403 },
};

/** Atraso máximo aceito em `migration_pending` (REQ-TEN-037/045). */
export const MAX_ACCEPTED_LAG = 1;
export const STATE_CACHE_TTL_SECONDS = 30;

/** O mínimo do cliente Redis (ioredis) que o gating usa. */
export interface StateCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

export interface GateOptions {
  readonly load: (tenantId: string) => Promise<TenantGateState | undefined>;
  readonly cache?: StateCache;
  readonly ttlSeconds?: number;
}

export interface Gate {
  /** Recusa a requisição do tenant do contexto se o estado não aceitar requisição de aplicação. */
  check(): Promise<void>;
  /** Remove o estado do cache (consumidor dos eventos `tenancy.tenant.*`). */
  invalidate(tenantId: string): Promise<void>;
}

export const stateCacheKey = (tenantId: string): string => `t:${tenantId}:state`;

export function decide(s: TenantGateState): AppError | undefined {
  if (s.state === 'migration_pending' && s.lag <= MAX_ACCEPTED_LAG) return undefined;
  const g = GATING[s.state];
  return g ? new AppError(g.code, g.status, { vars: { state: s.state, lag: s.lag } }) : undefined;
}

export function createGate(options: GateOptions): Gate {
  const ttl = options.ttlSeconds ?? STATE_CACHE_TTL_SECONDS;
  const cached = async (id: string): Promise<TenantGateState | undefined> => {
    try {
      const raw = await options.cache?.get(stateCacheKey(id));
      return raw ? (JSON.parse(raw) as TenantGateState) : undefined;
    } catch {
      return undefined; // cache fora do ar: a fonte responde
    }
  };
  return {
    async check() {
      const id = requireTenant();
      let s = await cached(id);
      if (!s) {
        s = await options.load(id);
        if (!s) throw new AppError('tenancy.tenant_not_found', 404, { vars: { tenant_id: id } });
        await options.cache?.set(stateCacheKey(id), JSON.stringify({ state: s.state, lag: s.lag }), 'EX', ttl).catch(() => undefined);
      }
      const err = decide(s);
      if (err) throw err;
    },
    async invalidate(tenantId) {
      await options.cache?.del(stateCacheKey(tenantId));
    },
  };
}

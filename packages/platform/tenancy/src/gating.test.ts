import { describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { runWithTenant } from './context.ts';
import { createGate, GATING, STATE_CACHE_TTL_SECONDS, type StateCache, type TenantGateState } from './gating.ts';

// T053 — gating por estado (data-model.md `tenant.state` e tabela de gating do §3; REQ-TEN-045).
const A = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f';

function memoryCache(): StateCache & { data: Map<string, { v: string; ttl: number }> } {
  const data = new Map<string, { v: string; ttl: number }>();
  return {
    data,
    get: async (k) => data.get(k)?.v ?? null,
    set: async (k, v, _mode, ttl) => void data.set(k, { v, ttl }),
    del: async (k) => void data.delete(k),
  };
}

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return undefined;
  } catch (e) {
    return e instanceof AppError ? `${e.code}:${e.status}` : String(e);
  }
};

describe('gating de requisição por estado do tenant', () => {
  it.each([
    ['active', 0, undefined],
    ['migration_pending', 1, undefined],
    ['migration_pending', 2, 'tenancy.version_lag:503'],
    ['provisioning', 0, 'tenancy.tenant_provisioning:503'],
    ['provisioning_failed', 0, 'tenancy.tenant_unavailable:503'],
    ['suspended', 0, 'tenancy.tenant_suspended:403'],
    ['archived', 0, 'tenancy.tenant_archived:403'],
  ] as [TenantGateState['state'], number, string | undefined][])('%s (atraso %i) → %s', async (state, lag, expected) => {
    const gate = createGate({ cache: memoryCache(), load: async () => ({ state, lag }) });
    expect(await codeOf(runWithTenant(A, () => gate.check()))).toBe(expected);
  });

  it('a tabela cobre todos os estados do data-model', () => {
    expect(Object.keys(GATING).sort()).toEqual(['active', 'archived', 'migration_pending', 'provisioning', 'provisioning_failed', 'suspended']);
  });

  it('sem tenant no contexto → tenancy.context_missing; tenant desconhecido → 404', async () => {
    const gate = createGate({ cache: memoryCache(), load: async () => undefined });
    expect(await codeOf(gate.check())).toBe('tenancy.context_missing:400');
    expect(await codeOf(runWithTenant(A, () => gate.check()))).toBe('tenancy.tenant_not_found:404');
  });

  it('cache t:{tenant_id}:state com TTL de 30 s, invalidado pelos eventos de estado', async () => {
    const cache = memoryCache();
    let loads = 0;
    let state: TenantGateState['state'] = 'active';
    const gate = createGate({ cache, load: async () => (loads++, { state, lag: 0 }) });
    await runWithTenant(A, () => gate.check());
    await runWithTenant(A, () => gate.check());
    expect(loads).toBe(1);
    expect(cache.data.get(`t:${A}:state`)).toEqual({ v: JSON.stringify({ state: 'active', lag: 0 }), ttl: STATE_CACHE_TTL_SECONDS });
    expect(STATE_CACHE_TTL_SECONDS).toBe(30);
    state = 'suspended';
    await gate.invalidate(A);
    expect(await codeOf(runWithTenant(A, () => gate.check()))).toBe('tenancy.tenant_suspended:403');
    expect(loads).toBe(2);
  });

  it('cache fora do ar não derruba a requisição: lê da fonte', async () => {
    const broken: StateCache = { get: async () => { throw new Error('redis fora'); }, set: async () => { throw new Error('redis fora'); }, del: async () => undefined };
    const gate = createGate({ cache: broken, load: async () => ({ state: 'active', lag: 0 }) });
    expect(await codeOf(runWithTenant(A, () => gate.check()))).toBeUndefined();
  });
});

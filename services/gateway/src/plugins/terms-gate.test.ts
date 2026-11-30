import { describe, expect, it } from 'vitest';
import { termsGate } from './terms-gate.ts';

// T063 — versão nova dos termos sem aceite: o painel responde `tenancy.terms_acceptance_required`, exceto a
// rota de termos; o estado fica em cache por tenant.
const T = '0190f0a1-0000-7000-8000-00000000000a';
function gate(pending: boolean) {
  const calls: string[] = [];
  const store = new Map<string, string>();
  const g = termsGate({
    coreUrl: 'http://core',
    gatewayToken: 'g'.repeat(40),
    redis: { get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: string) => (store.set(k, v), 'OK') } as never,
    fetch: (async (u: URL) => (calls.push(String(u)), new Response(JSON.stringify({ pending }), { status: 200 }))) as typeof fetch,
  });
  return { g, calls, store };
}
const req = (url: string, kind = 'staff') => ({ url, actor: { kind, subject_id: T, session_id: T, auth_time: 0 }, tenantId: T }) as never;

describe('portão dos termos', () => {
  it('termos pendentes bloqueiam o painel, menos a rota de termos; consulta uma vez e guarda', async () => {
    const { g, calls, store } = gate(true);
    await expect(g(req('/v1/tenant/team'))).rejects.toMatchObject({ code: 'tenancy.terms_acceptance_required', status: 403 });
    await expect(g(req('/v1/tenant/businesses'))).rejects.toMatchObject({ status: 403 });
    await expect(g(req('/v1/tenant/terms'))).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
    expect([...store.keys()]).toEqual([`t:${T}:terms`]);
  });

  it('em dia, consumidor e rotas fora do painel passam', async () => {
    const { g } = gate(false);
    await expect(g(req('/v1/tenant/team'))).resolves.toBeUndefined();
    const blocked = gate(true);
    await expect(blocked.g(req('/v1/consumer/me', 'consumer'))).resolves.toBeUndefined();
    await expect(blocked.g(req('/v1/public/x'))).resolves.toBeUndefined();
  });
});

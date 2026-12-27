import { matrix, ROUTES } from '@koovela/platform-authz';
import { describe, expect, it } from 'vitest';
import { buildGateway } from '../app.ts';

// Toda rota pública do contrato chega ao core pelo gateway. As telas são testadas com respostas simuladas,
// então uma rota fora da lista de prefixos só aparecia como 404 no ambiente (foi o caso de `/v1/series/*`).

/** Fora do repasse comum, com o motivo. Acrescentar aqui só com registro. */
const OUTSIDE: Readonly<Record<string, string>> = {
  'GET /v1/health': 'respondida pelo próprio gateway',
  'GET /v1/flags': 'respondida pelo próprio gateway',
  'GET /v1/admin/tenancy/tenants': 'repasse próprio, atrás do Cloudflare Access (cf-access.ts)',
  'POST /v1/admin/tenancy/actions': 'repasse próprio, atrás do Cloudflare Access (cf-access.ts)',
  'GET /v1/admin/tenancy/migration-runs': 'repasse próprio, atrás do Cloudflare Access (cf-access.ts)',
  'GET /v1/admin/tenancy/migration-runs/{run_id}/failures': 'repasse próprio, atrás do Cloudflare Access (cf-access.ts)',
  'POST /v1/admin/staff/{account_id}/mfa-reset': 'pendente: ainda sem tela que a use',
  'PUT /v1/admin/notification/templates/{code}': 'pendente: o caminho no core difere do contrato (011)',
  'PUT /v1/admin/notification/channel-policy': 'pendente: o caminho no core difere do contrato (011)',
};
const ID = '01900000-0000-7000-8000-000000000001';

async function gateway() {
  const calls: string[] = [];
  const sent: Record<string, string>[] = [];
  const app = await buildGateway({
    version: 't',
    corsAllowedOrigins: [],
    probes: [],
    rateLimit: { max: 10_000, windowSeconds: 60 },
    authn: { jwks: async () => ({ keys: [] }), revoked: { exists: async () => 0 } },
    tenants: { lookupSlug: async () => ({ tenant_id: ID, state: 'active' }) },
    core: {
      coreUrl: 'http://core:3000',
      fetch: (async (url: URL | string, init: RequestInit = {}) => {
        calls.push(`${init.method} ${new URL(String(url)).pathname}`);
        sent.push(init.headers as Record<string, string>);
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    },
  });
  return { app, calls, sent };
}

describe('rotas do contrato repassadas ao core', () => {
  it('comandos da série e das ocorrências chegam ao core', async () => {
    const { app, calls } = await gateway();
    for (const url of [`/v1/series/${ID}/end`, `/v1/series/${ID}/occurrences/3/cancel`]) {
      const r = await app.inject({ method: 'POST', url, payload: { scope: 'this' } });
      expect(r.statusCode).toBe(200);
      expect(calls.pop()).toBe(`POST ${url}`);
    }
  });

  it('webhook do provedor de pagamento leva a assinatura e o corpo intactos (REQ-PAG-023)', async () => {
    const { app, calls, sent } = await gateway();
    const r = await app.inject({ method: 'POST', url: '/v1/webhooks/psp/fake', payload: { id: 'evt_1', type: 'payment.approved' }, headers: { 'x-psp-signature': 'abc123' } });
    expect(r.statusCode).toBe(200);
    expect(calls).toEqual(['POST /v1/webhooks/psp/fake']);
    expect(sent[0]?.['x-psp-signature']).toBe('abc123');
  });

  it('nenhuma rota não interna do contrato fica sem repasse', async () => {
    const { app, calls } = await gateway();
    const missing: string[] = [];
    for (const r of ROUTES) {
      const name = `${r.method} ${r.path}`;
      if (matrix.actions[r.action]?.scope === 'internal' || name in OUTSIDE) continue;
      calls.length = 0;
      await app.inject({ method: r.method as 'GET', url: r.path.replace(/\{[^}]+\}/g, ID) });
      if (calls.length === 0) missing.push(name);
    }
    expect(missing).toEqual([]);
  });
});

import { randomUUID } from 'node:crypto';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerFinanceRoutes } from './finance.ts';

/**
 * Contrato das rotas da US7 (T047) sem banco: credenciais, papéis e validação respondem antes de ler dados.
 * O formato das respostas é conferido contra o SDK no teste de integração da conciliação.
 */
const GW = 'gw';
const TENANT = '01900000-0000-7000-8000-000000000001';

function headers(kind: 'staff' | 'platform_admin' | 'consumer', roles: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW,
    [TENANT_HEADER]: TENANT,
    [ROLES_HEADER]: roles,
    [ACTOR_HEADER]: encodeActor({
      kind,
      subject_id: randomUUID(),
      ...(kind === 'platform_admin' ? {} : { tenant_id: TENANT }),
      auth_time: Math.floor(Date.now() / 1000),
      session_id: randomUUID(),
    }),
  };
}

function app() {
  const a = Fastify();
  registerFinanceRoutes(a, {
    tenantDb: () => {
      throw new Error('o banco não deve ser lido');
    },
    gatewayToken: () => GW,
    serviceToken: () => 'svc',
  });
  return a;
}

describe('financeiro e conciliação: contrato (T047)', () => {
  it('financeSummary: 401 sem credencial, 403 fora de Proprietário e Gerente, 422 com período inválido', async () => {
    const a = app();
    expect((await a.inject({ method: 'GET', url: '/v1/tenant/finance/summary?from=2026-12-01&to=2026-12-31' })).statusCode).toBe(401);
    for (const roles of ['receptionist', 'professional']) {
      const r = await a.inject({ method: 'GET', url: '/v1/tenant/finance/summary?from=2026-12-01&to=2026-12-31', headers: headers('staff', roles) });
      expect(r.statusCode).toBe(403);
    }
    for (const q of ['from=2026-12-31&to=2026-12-01', 'from=2025-01-01&to=2026-12-31', 'from=2026-12-01', 'from=2026-12-01&to=2026-12-31&format=pdf']) {
      const r = await a.inject({ method: 'GET', url: `/v1/tenant/finance/summary?${q}`, headers: headers('staff', 'owner') });
      expect(r.statusCode, q).toBe(422);
    }
  });

  it('monthlyMetrics: 401 sem a credencial de serviço, 422 com mês inválido', async () => {
    const a = app();
    expect((await a.inject({ method: 'GET', url: '/v1/internal/payments/metrics?month=2026-12', headers: { [TENANT_HEADER]: TENANT } })).statusCode).toBe(401);
    const bad = await a.inject({ method: 'GET', url: '/v1/internal/payments/metrics?month=2026-13', headers: { authorization: 'Bearer svc', [TENANT_HEADER]: TENANT } });
    expect(bad.statusCode).toBe(422);
  });

  it('fila de divergências: só Financeiro/Ops; fechar exige tenant e justificativa', async () => {
    const a = app();
    const list = `/v1/admin/payments/reconciliation/issues?tenant_id=${TENANT}`;
    expect((await a.inject({ method: 'GET', url: list })).statusCode).toBe(401);
    expect((await a.inject({ method: 'GET', url: list, headers: headers('staff', 'owner') })).statusCode).toBe(403);
    expect((await a.inject({ method: 'GET', url: list, headers: headers('platform_admin', 'sre') })).statusCode).toBe(403);
    expect((await a.inject({ method: 'GET', url: '/v1/admin/payments/reconciliation/issues', headers: headers('platform_admin', 'finance_ops') })).statusCode).toBe(422);

    const close = `/v1/admin/payments/reconciliation/issues/abc/close?tenant_id=${TENANT}`;
    const fo = headers('platform_admin', 'finance_ops');
    expect((await a.inject({ method: 'POST', url: close, headers: fo, payload: { justification: 'curta' } })).statusCode).toBe(422);
    expect((await a.inject({ method: 'POST', url: close, headers: fo, payload: { justification: 'Justificativa longa o bastante', extra: 1 } })).statusCode).toBe(422);
  });
});

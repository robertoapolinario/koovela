import type { FastifyInstance } from 'fastify';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, currentTenant, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { registerIsolationCase } from '@koovela/testing-isolation';

/**
 * Casos de isolamento da spec 005 (T066; REQ-TEN-044, SC-004): negócio, filial, horário, prontidão,
 * visitas, QR, cadastro e termos de outro tenant respondem 404 a um Proprietário do tenant A.
 */
export interface BusinessIsolationDeps {
  readonly app: FastifyInstance;
  readonly gatewayToken: string;
  /** Cria no tenant do contexto (B) um negócio com uma filial. */
  seedBusiness(): Promise<{ businessId: string; branchId: string }>;
}

const owner = (gw: string) => ({
  [GATEWAY_TOKEN_HEADER]: gw,
  [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: currentTenant() as string }),
  [TENANT_HEADER]: currentTenant() as string,
  [ROLES_HEADER]: 'owner',
});

export function registerBusinessIsolationCases(d: BusinessIsolationDeps): void {
  const cases: [string, 'GET' | 'PATCH' | 'POST' | 'PUT', (r: { businessId: string; branchId: string }) => string, unknown?][] = [
    ['PATCH /v1/tenant/businesses/{id}', 'PATCH', (r) => `/v1/tenant/businesses/${r.businessId}`, { description: 'tentativa' }],
    ['GET /v1/tenant/businesses/{id}/readiness', 'GET', (r) => `/v1/tenant/businesses/${r.businessId}/readiness`],
    ['POST /v1/tenant/businesses/{id}/unpublish', 'POST', (r) => `/v1/tenant/businesses/${r.businessId}/unpublish`],
    ['GET /v1/tenant/businesses/{id}/visits', 'GET', (r) => `/v1/tenant/businesses/${r.businessId}/visits?from=2026-11-01&to=2026-11-30`],
    ['GET /v1/tenant/businesses/{id}/qr', 'GET', (r) => `/v1/tenant/businesses/${r.businessId}/qr`],
    ['GET /v1/tenant/branches?business_id', 'GET', (r) => `/v1/tenant/branches?business_id=${r.businessId}`],
    ['PATCH /v1/tenant/branches/{id}', 'PATCH', (r) => `/v1/tenant/branches/${r.branchId}`, { contact_phone: '11999990000' }],
    ['POST /v1/tenant/branches/{id}/clone', 'POST', (r) => `/v1/tenant/branches/${r.branchId}/clone`],
    ['POST /v1/tenant/branches/{id}/state', 'POST', (r) => `/v1/tenant/branches/${r.branchId}/state`, { to_state: 'active' }],
    ['GET /v1/tenant/branches/{id}/opening-hours', 'GET', (r) => `/v1/tenant/branches/${r.branchId}/opening-hours`],
    ['PUT /v1/tenant/branches/{id}/opening-hours', 'PUT', (r) => `/v1/tenant/branches/${r.branchId}/opening-hours`, { timezone: 'America/Sao_Paulo', weekly: [], exceptions: [] }],
  ];
  for (const [name, method, url, payload] of cases) {
    registerIsolationCase<{ businessId: string; branchId: string }>({
      domain: 'tenancy',
      name: `spec 005: ${name} de outro tenant`,
      kind: 'endpoint',
      seed: () => d.seedBusiness(),
      attempt: async (r) => {
        const res = await d.app.inject({ method, url: url(r), headers: owner(d.gatewayToken), ...(payload ? { payload: payload as Record<string, unknown> } : {}) });
        return { kind: 'endpoint', status: res.statusCode };
      },
    });
  }
  // Gerente do tenant A com o id de filial de B no escopo: o tenant decide antes do escopo.
  registerIsolationCase<{ businessId: string; branchId: string }>({
    domain: 'tenancy',
    name: 'spec 005: Gerente com filial de outro tenant no escopo',
    kind: 'endpoint',
    seed: () => d.seedBusiness(),
    attempt: async (r) => {
      const res = await d.app.inject({ method: 'GET', url: `/v1/tenant/branches/${r.branchId}/opening-hours`, headers: { ...owner(d.gatewayToken), [ROLES_HEADER]: 'manager', [BRANCH_SCOPE_HEADER]: r.branchId } });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });
}

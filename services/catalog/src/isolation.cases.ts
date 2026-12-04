import type { FastifyInstance } from 'fastify';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, currentTenant, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { registerIsolationCase } from '@koovela/testing-isolation';

// T050 — casos de isolamento multi-tenant do catalog (A tenta recursos de B → 404).
export interface CatalogIsolationSeed {
  readonly businessId: string;
  readonly branchId: string;
  readonly groupId: string;
  readonly deletableGroupId: string;
  readonly serviceId: string;
  readonly deletableServiceId: string;
  readonly versionId: string;
  readonly comboId: string;
  readonly packageId: string;
}

export interface CatalogIsolationDeps {
  readonly app: FastifyInstance;
  readonly gatewayToken: string;
  readonly serviceToken: string;
  seedCatalog(): Promise<CatalogIsolationSeed>;
}

const ownerHeaders = (gw: string) => ({
  [GATEWAY_TOKEN_HEADER]: gw,
  [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: currentTenant() as string }),
  [TENANT_HEADER]: currentTenant() as string,
  [ROLES_HEADER]: 'owner',
});

export function registerCatalogIsolationCases(d: CatalogIsolationDeps): void {
  const endpoints: [string, 'GET' | 'PATCH' | 'POST' | 'PUT' | 'DELETE', (s: CatalogIsolationSeed) => string, unknown?][] = [
    ['PATCH /v1/tenant/catalog/groups/{id}', 'PATCH', (s) => `/v1/tenant/catalog/groups/${s.groupId}`, { name: 'Invasão' }],
    ['DELETE /v1/tenant/catalog/groups/{id}', 'DELETE', (s) => `/v1/tenant/catalog/groups/${s.deletableGroupId}`],
    ['PATCH /v1/tenant/catalog/services/{id}', 'PATCH', (s) => `/v1/tenant/catalog/services/${s.serviceId}`, { name: 'Invasão' }],
    ['DELETE /v1/tenant/catalog/services/{id}', 'DELETE', (s) => `/v1/tenant/catalog/services/${s.deletableServiceId}`],
    ['GET /v1/tenant/catalog/services/{id}/versions', 'GET', (s) => `/v1/tenant/catalog/services/${s.serviceId}/versions`],
    ['PUT /v1/tenant/catalog/services/{id}/branches/{branch}', 'PUT', (s) => `/v1/tenant/catalog/services/${s.serviceId}/branches/${s.branchId}`, { available: false }],
    ['PATCH /v1/tenant/catalog/combos/{id}', 'PATCH', (s) => `/v1/tenant/catalog/combos/${s.comboId}`, { name: 'Invasão' }],
    ['PATCH /v1/tenant/catalog/packages/{id}', 'PATCH', (s) => `/v1/tenant/catalog/packages/${s.packageId}`, { name: 'Invasão' }],
    ['POST /v1/tenant/catalog/import (target de B)', 'POST', (_s) => '/v1/tenant/catalog/import', undefined],
  ];

  for (const [name, method, url, payload] of endpoints) {
    registerIsolationCase<CatalogIsolationSeed>({
      domain: 'catalog',
      name: `spec 006: ${name} de outro tenant`,
      kind: 'endpoint',
      seed: () => d.seedCatalog(),
      attempt: async (s) => {
        const body =
          method === 'POST' && url(s).endsWith('/import')
            ? { source_business_id: s.businessId, target_business_id: s.businessId }
            : payload;
        const res = await d.app.inject({
          method,
          url: url(s),
          headers: ownerHeaders(d.gatewayToken),
          ...(body ? { payload: body as Record<string, unknown> } : {}),
        });
        return { kind: 'endpoint', status: res.statusCode };
      },
    });
  }

  registerIsolationCase<CatalogIsolationSeed>({
    domain: 'catalog',
    name: 'spec 006: Gerente com escopo em filial de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedCatalog(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'PUT',
        url: `/v1/tenant/catalog/services/${s.serviceId}/branches/${s.branchId}`,
        headers: { ...ownerHeaders(d.gatewayToken), [ROLES_HEADER]: 'manager', [BRANCH_SCOPE_HEADER]: s.branchId },
        payload: { available: false },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  registerIsolationCase<CatalogIsolationSeed>({
    domain: 'catalog',
    name: 'spec 006: API interna GET /v1/internal/catalog/versions/{id} de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedCatalog(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'GET',
        url: `/v1/internal/catalog/versions/${s.versionId}`,
        headers: { authorization: `Bearer ${d.serviceToken}`, [TENANT_HEADER]: currentTenant() as string },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });
}

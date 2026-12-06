import type { FastifyInstance } from 'fastify';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, currentTenant, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { registerIsolationCase } from '@koovela/testing-isolation';

export interface WorkforceIsolationSeed {
  readonly businessId: string;
  readonly branchId: string;
  readonly professionalId: string;
  readonly scheduleId: string;
  readonly timeOffId: string;
  readonly ruleId: string;
}

export interface WorkforceIsolationDeps {
  readonly app: FastifyInstance;
  readonly gatewayToken: string;
  readonly serviceToken: string;
  seedWorkforce(): Promise<WorkforceIsolationSeed>;
}

const ownerHeaders = (gw: string) => ({
  [GATEWAY_TOKEN_HEADER]: gw,
  [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: currentTenant() as string }),
  [TENANT_HEADER]: currentTenant() as string,
  [ROLES_HEADER]: 'owner',
});

export function registerWorkforceIsolationCases(d: WorkforceIsolationDeps): void {
  const endpoints: [string, 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', (s: WorkforceIsolationSeed) => string, unknown?][] = [
    ['GET /v1/tenant/professionals/{id}', 'GET', (s) => `/v1/tenant/professionals/${s.professionalId}`],
    ['PATCH /v1/tenant/professionals/{id}', 'PATCH', (s) => `/v1/tenant/professionals/${s.professionalId}`, { display_name: 'Invasão' }],
    ['PUT /v1/tenant/professionals/{id}/services', 'PUT', (s) => `/v1/tenant/professionals/${s.professionalId}/services`, { items: [] }],
    ['GET /v1/tenant/professionals/{id}/schedules', 'GET', (s) => `/v1/tenant/professionals/${s.professionalId}/schedules`],
    ['DELETE /v1/tenant/professionals/{id}/schedules/{sid}', 'DELETE', (s) => `/v1/tenant/professionals/${s.professionalId}/schedules/${s.scheduleId}`],
    ['POST /v1/tenant/time-off/{id}/decision', 'POST', (s) => `/v1/tenant/time-off/${s.timeOffId}/decision`, { decision: 'approve' }],
    ['DELETE /v1/tenant/commission/rules/{id}', 'DELETE', (s) => `/v1/tenant/commission/rules/${s.ruleId}`],
    ['GET /v1/tenant/professionals/{id}/commissions', 'GET', (s) => `/v1/tenant/professionals/${s.professionalId}/commissions`],
    ['POST /v1/tenant/professionals/{id}/end', 'POST', (s) => `/v1/tenant/professionals/${s.professionalId}/end`, { end_date: '2026-12-31' }],
  ];

  for (const [name, method, url, payload] of endpoints) {
    registerIsolationCase<WorkforceIsolationSeed>({
      domain: 'workforce',
      name: `spec 007: ${name} de outro tenant`,
      kind: 'endpoint',
      seed: () => d.seedWorkforce(),
      attempt: async (s) => {
        const res = await d.app.inject({
          method,
          url: url(s),
          headers: ownerHeaders(d.gatewayToken),
          ...(payload ? { payload: payload as Record<string, unknown> } : {}),
        });
        return { kind: 'endpoint', status: res.statusCode };
      },
    });
  }

  registerIsolationCase<WorkforceIsolationSeed>({
    domain: 'workforce',
    name: 'spec 007: Gerente com escopo em filial de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedWorkforce(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'GET',
        url: `/v1/tenant/professionals/${s.professionalId}`,
        headers: { ...ownerHeaders(d.gatewayToken), [ROLES_HEADER]: 'manager', [BRANCH_SCOPE_HEADER]: s.branchId },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  registerIsolationCase<WorkforceIsolationSeed>({
    domain: 'workforce',
    name: 'spec 007: API interna work-intervals de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedWorkforce(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'GET',
        url: `/v1/internal/workforce/professionals/${s.professionalId}/work-intervals?branch_id=${s.branchId}&from=2026-07-06T00:00:00Z&to=2026-07-07T00:00:00Z`,
        headers: { authorization: `Bearer ${d.serviceToken}`, [TENANT_HEADER]: currentTenant() as string },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  registerIsolationCase<WorkforceIsolationSeed>({
    domain: 'workforce',
    name: 'spec 007: API interna time-off/check de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedWorkforce(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'GET',
        url: `/v1/internal/workforce/professionals/${s.professionalId}/time-off/check?from=2026-07-06T00:00:00Z&to=2026-07-07T00:00:00Z`,
        headers: { authorization: `Bearer ${d.serviceToken}`, [TENANT_HEADER]: currentTenant() as string },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });
}

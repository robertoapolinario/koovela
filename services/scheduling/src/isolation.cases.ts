import type { FastifyInstance } from 'fastify';
import { newId } from '@koovela/platform-outbox';
import {
  ACTOR_HEADER,
  BRANCH_SCOPE_HEADER,
  currentTenant,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
  TENANT_HEADER,
} from '@koovela/platform-tenancy';
import { registerIsolationCase } from '@koovela/testing-isolation';

export interface SchedulingIsolationSeed {
  readonly tenantId: string;
  readonly businessId: string;
  readonly branchId: string;
  readonly serviceId: string;
  readonly professionalId: string;
  readonly occupancyId: string;
  readonly appointmentId: string;
  readonly consumerId: string;
  /** Série recorrente com a vez 1 no agendamento acima (spec 013, T037). */
  readonly seriesId: string;
}

export interface SchedulingIsolationDeps {
  readonly app: FastifyInstance;
  readonly gatewayToken: string;
  readonly serviceToken: string;
  seedScheduling(): Promise<SchedulingIsolationSeed>;
}

const ownerHeaders = (gw: string) => ({
  [GATEWAY_TOKEN_HEADER]: gw,
  [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: currentTenant() as string }),
  [TENANT_HEADER]: currentTenant() as string,
  [ROLES_HEADER]: 'owner',
});

export function registerSchedulingIsolationCases(d: SchedulingIsolationDeps): void {
  const internalOps: [string, 'POST' | 'GET', (s: SchedulingIsolationSeed) => string, unknown?, boolean?][] = [
    ['POST /v1/internal/scheduling/occupancies/{id}/extend', 'POST', (s) => `/v1/internal/scheduling/occupancies/${s.occupancyId}/extend`],
    ['POST /v1/internal/scheduling/occupancies/{id}/confirm', 'POST', (s) => `/v1/internal/scheduling/occupancies/${s.occupancyId}/confirm`, { appointment_id: newId() }, true],
    ['POST /v1/internal/scheduling/occupancies/{id}/release', 'POST', (s) => `/v1/internal/scheduling/occupancies/${s.occupancyId}/release`, { reason: 'cancelled' }, true],
  ];

  for (const [name, method, url, payload, needsIdem] of internalOps) {
    registerIsolationCase<SchedulingIsolationSeed>({
      domain: 'scheduling',
      name: `spec 008: ${name} de outro tenant`,
      kind: 'endpoint',
      seed: () => d.seedScheduling(),
      attempt: async (s) => {
        const res = await d.app.inject({
          method,
          url: url(s),
          headers: {
            authorization: `Bearer ${d.serviceToken}`,
            [TENANT_HEADER]: currentTenant() as string,
            ...(needsIdem ? { 'idempotency-key': newId() } : {}),
          },
          ...(payload ? { payload: payload as Record<string, unknown> } : {}),
        });
        return { kind: 'endpoint', status: res.statusCode };
      },
    });
  }

  registerIsolationCase<SchedulingIsolationSeed>({
    domain: 'scheduling',
    name: 'spec 008: GET /v1/tenant/availability para filial de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedScheduling(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'GET',
        url: `/v1/tenant/availability?branch_id=${s.branchId}&item_kind=service&item_id=${s.serviceId}&from=2026-08-10&days=1`,
        headers: ownerHeaders(d.gatewayToken),
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  registerIsolationCase<SchedulingIsolationSeed>({
    domain: 'scheduling',
    name: 'spec 008: Gerente com branch_scope na filial de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedScheduling(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'GET',
        url: `/v1/tenant/availability?branch_id=${s.branchId}&item_kind=service&item_id=${s.serviceId}&from=2026-08-10&days=1`,
        headers: { ...ownerHeaders(d.gatewayToken), [ROLES_HEADER]: 'manager', [BRANCH_SCOPE_HEADER]: s.branchId },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  registerIsolationCase<SchedulingIsolationSeed>({
    domain: 'scheduling',
    name: 'spec 009: GET /v1/tenant/appointments/{id} de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedScheduling(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'GET',
        url: `/v1/tenant/appointments/${s.appointmentId}`,
        headers: ownerHeaders(d.gatewayToken),
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  registerIsolationCase<SchedulingIsolationSeed>({
    domain: 'scheduling',
    name: 'spec 009: GET /v1/tenant/appointments/{id}/history de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedScheduling(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'GET',
        url: `/v1/tenant/appointments/${s.appointmentId}/history`,
        headers: ownerHeaders(d.gatewayToken),
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  registerIsolationCase<SchedulingIsolationSeed>({
    domain: 'scheduling',
    name: 'spec 009: POST /v1/tenant/appointments/{id}/cancel de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedScheduling(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'POST',
        url: `/v1/tenant/appointments/${s.appointmentId}/cancel`,
        headers: { ...ownerHeaders(d.gatewayToken), 'idempotency-key': newId() },
        payload: { reason: 'Tentativa cruzada' },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  registerIsolationCase<SchedulingIsolationSeed>({
    domain: 'scheduling',
    name: 'spec 009: GET /v1/tenant/agenda para filial de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedScheduling(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'GET',
        url: `/v1/tenant/agenda?branch_id=${s.branchId}&view=day&date=2026-08-10`,
        headers: ownerHeaders(d.gatewayToken),
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  registerIsolationCase<SchedulingIsolationSeed>({
    domain: 'scheduling',
    name: 'spec 009: Consumidor de outro tenant não vê agendamento via GET /v1/consumer/appointments/{id}',
    kind: 'endpoint',
    seed: () => d.seedScheduling(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'GET',
        url: `/v1/consumer/appointments/${s.appointmentId}`,
        headers: {
          [GATEWAY_TOKEN_HEADER]: d.gatewayToken,
          [ACTOR_HEADER]: encodeActor({
            kind: 'consumer',
            subject_id: currentTenant() === s.tenantId ? s.consumerId : newId(),
            session_id: newId(),
            auth_time: 0,
          }),
          [ROLES_HEADER]: 'consumer',
        },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });
}

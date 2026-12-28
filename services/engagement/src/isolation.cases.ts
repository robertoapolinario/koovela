import type { FastifyInstance } from 'fastify';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, currentTenant, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { registerIsolationCase } from '@koovela/testing-isolation';

export interface ReviewIsolationDeps {
  readonly app: FastifyInstance;
  readonly gatewayToken: string;
  /** Consumidor atendido só naquele tenant. */
  readonly consumerOf: (tenantId: string) => string;
  /** Atendimento concluído do consumidor do tenant, ainda sem avaliação ou já avaliado. Devolve o id. */
  readonly seed: (tenantId: string, reviewed: boolean) => Promise<string>;
}

/** Casos de isolamento da spec 016 (T035; CONST II): o atendimento de outro tenant responde 404. */
export function registerEngagementIsolationCases(d: ReviewIsolationDeps): void {
  for (const method of ['GET', 'POST', 'PATCH', 'DELETE'] as const) {
    registerIsolationCase<string>({
      domain: 'engagement',
      name: `spec 016: ${method} /v1/consumer/appointments/{id}/review de outro tenant`,
      kind: 'endpoint',
      seed: () => d.seed(currentTenant() as string, method === 'PATCH' || method === 'DELETE'),
      attempt: async (appointmentId, { actor }) => {
        const res = await d.app.inject({
          method,
          url: `/v1/consumer/appointments/${appointmentId}/review`,
          headers: {
            [GATEWAY_TOKEN_HEADER]: d.gatewayToken,
            [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: d.consumerOf(actor.tenant_id), session_id: newId(), auth_time: 0 }),
            ...(method === 'POST' ? { 'idempotency-key': newId() } : {}),
          },
          ...(method === 'POST' || method === 'PATCH' ? { payload: { rating: 5 } } : {}),
        });
        return { kind: 'endpoint', status: res.statusCode };
      },
    });
  }
}

export interface TeamIsolationDeps {
  readonly app: FastifyInstance;
  readonly gatewayToken: string;
  /** Avaliação já publicada no tenant. Devolve o id dela. */
  readonly seed: (tenantId: string) => Promise<string>;
}

/** Respostas e denúncias (T035): o Proprietário de um tenant não alcança a avaliação de outro. */
export function registerTeamIsolationCases(d: TeamIsolationDeps): void {
  const routes = [
    ['PUT', 'reply', { body: 'Obrigada pela visita!' }],
    ['POST', 'report', { reason: 'spam' }],
  ] as const;
  for (const [method, action, payload] of routes) {
    registerIsolationCase<string>({
      domain: 'engagement',
      name: `spec 016: ${method} /v1/tenant/reviews/{id}/${action} de outro tenant`,
      kind: 'endpoint',
      seed: () => d.seed(currentTenant() as string),
      attempt: async (reviewId, { actor }) => {
        const res = await d.app.inject({
          method,
          url: `/v1/tenant/reviews/${reviewId}/${action}`,
          headers: {
            [GATEWAY_TOKEN_HEADER]: d.gatewayToken,
            [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), tenant_id: actor.tenant_id, auth_time: 0 }),
            [TENANT_HEADER]: actor.tenant_id,
            [ROLES_HEADER]: 'owner',
          },
          payload,
        });
        return { kind: 'endpoint', status: res.statusCode };
      },
    });
  }
}

export interface CareIsolationSeed {
  /** Atendimento ainda sem anotação: só cabe uma por colaborador. */
  readonly openAppointmentId: string;
  readonly consumerId: string;
  readonly noteId: string;
  readonly alertId: string;
}
export interface CareIsolationDeps {
  readonly app: FastifyInstance;
  readonly gatewayToken: string;
  /** Conta de quem atendeu, a mesma nos dois tenants: só o tenant muda entre a tentativa e o controle. */
  readonly professionalAccount: string;
  /** Atendimento com anotação e alerta do colaborador. */
  readonly seed: (tenantId: string) => Promise<CareIsolationSeed>;
}

/** Anotações, alertas, ficha e preferências (spec 020, T041; CONST II). */
export function registerCareIsolationCases(d: CareIsolationDeps): void {
  const routes: readonly (readonly ['GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE', string, 'owner' | 'professional', (s: CareIsolationSeed) => string, Record<string, unknown>?])[] = [
    ['POST', 'appointments/{id}/care-notes', 'professional', (s) => `appointments/${s.openAppointmentId}/care-notes`, { body: 'Outra anotação' }],
    ['PATCH', 'care-notes/{id}', 'professional', (s) => `care-notes/${s.noteId}`, { body: 'Texto trocado' }],
    ['POST', 'care-notes/{id}/addenda', 'professional', (s) => `care-notes/${s.noteId}/addenda`, { body: 'Adendo' }],
    ['DELETE', 'care-alerts/{id}', 'professional', (s) => `care-alerts/${s.alertId}`],
    ['GET', 'consumers/{id}/record', 'owner', (s) => `consumers/${s.consumerId}/record`],
    ['PUT', 'consumers/{id}/profile', 'owner', (s) => `consumers/${s.consumerId}/profile`, { preferred_name: 'Trocado' }],
  ];
  for (const [method, name, role, path, payload] of routes) {
    registerIsolationCase<CareIsolationSeed>({
      domain: 'engagement',
      name: `spec 020: ${method} /v1/tenant/${name} de outro tenant`,
      kind: 'endpoint',
      seed: () => d.seed(currentTenant() as string),
      attempt: async (seeded, { actor }) => {
        const res = await d.app.inject({
          method,
          url: `/v1/tenant/${path(seeded)}`,
          headers: {
            [GATEWAY_TOKEN_HEADER]: d.gatewayToken,
            [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: d.professionalAccount, session_id: newId(), tenant_id: actor.tenant_id, auth_time: 0 }),
            [TENANT_HEADER]: actor.tenant_id,
            [ROLES_HEADER]: role,
          },
          ...(payload ? { payload } : {}),
        });
        return { kind: 'endpoint', status: res.statusCode };
      },
    });
  }
}

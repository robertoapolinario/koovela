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

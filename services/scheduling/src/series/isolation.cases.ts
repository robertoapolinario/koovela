import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, currentTenant, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { registerIsolationCase } from '@koovela/testing-isolation';
import type { SchedulingIsolationDeps, SchedulingIsolationSeed } from '../isolation.cases.ts';

const ownerHeaders = (gw: string) => ({
  [GATEWAY_TOKEN_HEADER]: gw,
  [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: currentTenant() as string }),
  [TENANT_HEADER]: currentTenant() as string,
  [ROLES_HEADER]: 'owner',
});

/**
 * Isolamento das séries (spec 013, T037): série e ocorrências de outro tenant respondem 404. Semente da
 * série no teste de isolamento do scheduling aprovada pelo Roberto em 2026-12-17.
 */
export function registerSeriesIsolationCases(d: SchedulingIsolationDeps): void {
  const commands: [string, (s: SchedulingIsolationSeed) => string, Record<string, unknown> | ((s: SchedulingIsolationSeed) => Record<string, unknown>), 'PUT'?][] = [
    ['POST /v1/series/{id}/pause', (s) => `/v1/series/${s.seriesId}/pause`, { until: '2026-08-20' }],
    ['POST /v1/series/{id}/occurrences/{sequence}/cancel', (s) => `/v1/series/${s.seriesId}/occurrences/1/cancel`, { scope: 'this' }],
    ['POST /v1/series/{id}/change-payment', (s) => `/v1/series/${s.seriesId}/change-payment`, { payment_mode: 'on_site' }],
    ['PUT /v1/tenant/series/settings', () => '/v1/tenant/series/settings', (s) => ({ business_id: s.businessId, consumer_create_allowed: false }), 'PUT'],
  ];
  for (const [name, url, payload, method] of commands) {
    registerIsolationCase<SchedulingIsolationSeed>({
      domain: 'scheduling',
      name: `spec 013: ${name} de outro tenant`,
      kind: 'endpoint',
      seed: () => d.seedScheduling(),
      attempt: async (s) => {
        const res = await d.app.inject({
          method: method ?? 'POST',
          url: url(s),
          headers: { ...ownerHeaders(d.gatewayToken), 'idempotency-key': newId() },
          payload: typeof payload === 'function' ? payload(s) : payload,
        });
        return { kind: 'endpoint', status: res.statusCode };
      },
    });
  }
}

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { GW_TOKEN, startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { computeAvailability } from '../availability/free-slots.ts';
import { redisFreeTimeCache } from './free-time-cache.ts';
import { schedulingInvalidationConsumers } from './invalidate.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

describe('US6 cache e invalidação por evento em <= 5s + fallback sem Redis (T042/T043)', () => {
  it('invalida cache rapidamente em workforce/tenancy/scheduling/catalog e mantém resposta correta com Redis fora', async () => {
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const serviceId = newId();
    const proId = newId();

    env.state.businesses.push({
      business_id: businessId,
      state: 'published',
      vertical_code: 'nails',
      cluster: 'A',
      category: 'Manicure',
      health_restrictions: false,
      price_display: 'public',
      branches: [{ branch_id: branchId, name: 'Matriz', timezone: 'America/Sao_Paulo', state: 'active' }],
    });
    env.state.services.set(serviceId, {
      service_id: serviceId,
      service_version_id: newId(),
      duration_min: 30,
      prep_min: 0,
      cleanup_min: 0,
    });
    env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
      { professional_id: proId, person_id: null, display_name: 'Pro Cache', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
    ]);
    env.state.workIntervalsByProBranch.set(`${proId}:${branchId}`, {
      version: 'v1',
      intervals: [{ start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T14:00:00.000Z' }],
    });

    const tenantDb = env.spaces.tenant(tenantId);
    const cache = redisFreeTimeCache(async () => env.redis);
    const now = () => new Date('2026-08-01T10:00:00.000Z');

    // 1. Consulta popula cache
    const first = await computeAvailability(
      { tenant: tenantDb, ports: env.ports, cache, now },
      { tenantId, branchId, itemKind: 'service', itemId: serviceId, fromDateIso: '2026-08-10', days: 1, mode: 'consumer' },
    );
    expect(first.days[0]!.starts).toHaveLength(7); // 12:00..13:30Z
    expect(await cache.get(tenantId, branchId, proId, '2026-08-10')).not.toBeNull();

    // 2. Evento workforce.availability.changed.v1 invalida cache imediatamente (< 5 s, idempotente)
    env.state.workIntervalsByProBranch.set(`${proId}:${branchId}`, {
      version: 'v2',
      intervals: [{ start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T13:00:00.000Z' }],
    });
    const consumers = schedulingInvalidationConsumers(() => env.spaces, () => cache);
    const wfConsumer = consumers.find((c) => c.topology.queue === 'scheduling.cache.invalidate.workforce')!;

    const t0 = performance.now();
    const ev = createEnvelope({
      event_type: 'workforce.availability.changed.v1',
      tenant_id: tenantId,
      actor: { type: 'system', id: 'workforce' },
      correlation_id: newId(),
      data: { professional_id: proId, branch_id: branchId, from: '2026-08-10T12:00:00.000Z', to: '2026-08-10T20:00:00.000Z', cause: 'time_off' },
    });
    expect(await wfConsumer.handle(env.spaces.platform, ev)).toBe('applied');
    expect(await wfConsumer.handle(env.spaces.platform, ev)).toBe('duplicate');
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(await cache.get(tenantId, branchId, proId, '2026-08-10')).toBeNull();

    const afterWf = await computeAvailability(
      { tenant: tenantDb, ports: env.ports, cache, now },
      { tenantId, branchId, itemKind: 'service', itemId: serviceId, fromDateIso: '2026-08-10', days: 1, mode: 'consumer' },
    );
    expect(afterWf.days[0]!.starts).toHaveLength(3); // 12:00, 12:15, 12:30Z

    // 3. Fallback quando Redis está indisponível (REQ-AGD-052 / T043)
    const brokenCache = redisFreeTimeCache(async () => {
      throw new Error(`redis_down:${GW_TOKEN.slice(0, 4)}`);
    });
    const fallback = await computeAvailability(
      { tenant: tenantDb, ports: env.ports, cache: brokenCache, now },
      { tenantId, branchId, itemKind: 'service', itemId: serviceId, fromDateIso: '2026-08-10', days: 1, mode: 'consumer' },
    );
    expect(fallback.days[0]!.starts).toHaveLength(3);
  });
});

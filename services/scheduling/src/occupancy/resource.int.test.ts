import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { releaseOccupancy } from './release.ts';
import { createOccupancy } from './write.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

describe('US7 portão de concorrência de recurso compartilhado (T048; REQ-AGD-060)', () => {
  it('50 pedidos de profissionais distintos no mesmo resource_id geram exatamente 1 sucesso; liberação limpa células do recurso', async () => {
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const serviceId = newId();
    const resourceId = newId();
    const pros = Array.from({ length: 10 }, () => newId());

    env.state.businesses.push({
      business_id: businessId,
      state: 'published',
      vertical_code: 'aesthetics',
      cluster: 'B',
      category: 'Estética clínica',
      health_restrictions: false,
      price_display: 'public',
      branches: [{ branch_id: branchId, name: 'Unidade', timezone: 'America/Sao_Paulo', state: 'active' }],
    });
    env.state.services.set(serviceId, {
      service_id: serviceId,
      service_version_id: newId(),
      duration_min: 30,
      prep_min: 5,
      cleanup_min: 5,
    });
    env.state.eligibleByBranchItem.set(
      `${branchId}:service:${serviceId}`,
      pros.map((pid, idx) => ({
        professional_id: pid,
        person_id: null,
        display_name: `Pro ${idx}`,
        duration_min: null,
        valid_from: '2026-01-01T00:00:00Z',
      })),
    );
    for (const pid of pros) {
      env.state.workIntervalsByProBranch.set(`${pid}:${branchId}`, {
        version: 'v1',
        intervals: [{ start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T20:00:00.000Z' }],
      });
    }

    const tenantDb = env.spaces.tenant(tenantId);
    const now = () => new Date('2026-08-01T10:00:00.000Z');

    const race = await Promise.allSettled(
      Array.from({ length: 50 }, (_, idx) =>
        createOccupancy(
          { tenant: tenantDb, ports: env.ports, getRedis: async () => env.redis, now },
          {
            tenantId,
            branch_id: branchId,
            item_kind: 'service',
            item_id: serviceId,
            professional_id: pros[idx % pros.length]!,
            resource_id: resourceId,
            start: '2026-08-10T14:00:00.000Z',
            origin: 'staff_panel',
            kind: 'definitive',
            appointment_id: newId(),
            correlationId: newId(),
          },
        ),
      ),
    );

    const wins = race.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof createOccupancy>>> => r.status === 'fulfilled');
    expect(wins).toHaveLength(1);
    expect(race.filter((r) => r.status === 'rejected')).toHaveLength(49);

    const resCellsBefore = await tenantDb.selectFrom('scheduling_resource_cell').selectAll().execute();
    expect(resCellsBefore.length).toBeGreaterThan(0);

    await releaseOccupancy(
      { tenant: tenantDb, now },
      { tenantId, occupancyId: wins[0]!.value.occupancy_id, reason: 'cancelled', correlationId: newId() },
    );
    expect(await tenantDb.selectFrom('scheduling_resource_cell').selectAll().execute()).toHaveLength(0);
  });
});

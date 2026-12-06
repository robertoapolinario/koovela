import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { SlotTakenError } from '../http/problem.ts';
import { createOccupancy } from './write.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

describe('US2 portão de concorrência: 50 pedidos simultâneos -> exatamente 1 sucesso (REQ-AGD-071 / SC-001)', () => {
  it('50 requisições concorrentes para a mesma janela produzem exatamente 1 ocupação e 49 slot_taken com alternativas', async () => {
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const serviceId = newId();
    const svId = newId();
    const proId = newId();

    env.state.businesses.push({
      business_id: businessId,
      state: 'published',
      vertical_code: 'hair',
      cluster: 'A',
      category: 'Cabelo',
      health_restrictions: false,
      price_display: 'public',
      branches: [{ branch_id: branchId, name: 'Matriz', timezone: 'America/Sao_Paulo', state: 'active' }],
    });
    env.state.services.set(serviceId, {
      service_id: serviceId,
      service_version_id: svId,
      duration_min: 30,
      prep_min: 5,
      cleanup_min: 5,
    });
    env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
      { professional_id: proId, person_id: null, display_name: 'Pro Concorrência', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
    ]);
    env.state.workIntervalsByProBranch.set(`${proId}:${branchId}`, {
      version: 'v1',
      intervals: [{ start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T20:00:00.000Z' }],
    });

    const tenantDb = env.spaces.tenant(tenantId);
    const now = () => new Date('2026-08-01T10:00:00.000Z');

    const results = await Promise.allSettled(
      Array.from({ length: 50 }, (_, idx) =>
        createOccupancy(
          { tenant: tenantDb, ports: env.ports, getRedis: async () => env.redis, now },
          {
            tenantId,
            branch_id: branchId,
            item_kind: 'service',
            item_id: serviceId,
            professional_id: proId,
            start: '2026-08-10T13:00:00.000Z',
            origin: idx % 2 === 0 ? 'consumer_app' : 'staff_panel',
            kind: 'definitive',
            appointment_id: newId(),
            correlationId: newId(),
          },
        ),
      ),
    );

    const successes = results.filter((r) => r.status === 'fulfilled');
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(49);
    for (const f of failures) {
      expect(f.reason).toBeInstanceOf(SlotTakenError);
      const stErr = f.reason as SlotTakenError;
      expect(stErr.code).toBe('scheduling.slot_taken');
      expect(stErr.alternatives.length).toBeGreaterThan(0);
      expect(stErr.alternatives.length).toBeLessThanOrEqual(3);
    }

    const occRows = await tenantDb
      .selectFrom('scheduling_occupancy')
      .select('occupancy_id')
      .where('professional_id', '=', uuidToBin(proId))
      .execute();
    expect(occRows).toHaveLength(1);
  });
});

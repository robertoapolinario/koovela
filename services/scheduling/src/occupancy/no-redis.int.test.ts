import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { SlotTakenError } from '../http/problem.ts';
import { createOccupancy } from './write.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: false });
});
afterAll(async () => env?.stop());

describe('US2 sem Redis (T019): PK das células impede sobreposição mesmo sem lock (REQ-AGD-021)', () => {
  it('rejeita sobreposição parcial (10:15 sobre 10:00..10:30) só com a PK do banco', async () => {
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const serviceId = newId();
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
      service_version_id: newId(),
      duration_min: 30,
      prep_min: 0,
      cleanup_min: 0,
    });
    env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
      { professional_id: proId, person_id: null, display_name: 'Pro NoRedis', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
    ]);
    env.state.workIntervalsByProBranch.set(`${proId}:${branchId}`, {
      version: 'v1',
      intervals: [{ start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T20:00:00.000Z' }],
    });

    const tenantDb = env.spaces.tenant(tenantId);
    const now = () => new Date('2026-08-01T10:00:00.000Z');
    const getRedis = async () => null;

    await createOccupancy(
      { tenant: tenantDb, ports: env.ports, getRedis, now },
      {
        tenantId,
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: proId,
        start: '2026-08-10T13:00:00.000Z',
        origin: 'consumer_app',
        kind: 'definitive',
        appointment_id: newId(),
        correlationId: newId(),
      },
    );

    await expect(
      createOccupancy(
        { tenant: tenantDb, ports: env.ports, getRedis, now },
        {
          tenantId,
          branch_id: branchId,
          item_kind: 'service',
          item_id: serviceId,
          professional_id: proId,
          start: '2026-08-10T13:15:00.000Z',
          origin: 'staff_panel',
          kind: 'definitive',
          appointment_id: newId(),
          correlationId: newId(),
        },
      ),
    ).rejects.toThrow(SlotTakenError);

    // Concorrência sem Redis: 15 requisições simultâneas → apenas 1 sucesso
    const race = await Promise.allSettled(
      Array.from({ length: 15 }, () =>
        createOccupancy(
          { tenant: tenantDb, ports: env.ports, getRedis, now },
          {
            tenantId,
            branch_id: branchId,
            item_kind: 'service',
            item_id: serviceId,
            professional_id: proId,
            start: '2026-08-10T15:00:00.000Z',
            origin: 'consumer_web',
            kind: 'definitive',
            appointment_id: newId(),
            correlationId: newId(),
          },
        ),
      ),
    );
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(race.filter((r) => r.status === 'rejected')).toHaveLength(14);
  });
});

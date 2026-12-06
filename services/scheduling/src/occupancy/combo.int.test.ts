import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { createOccupancy } from './write.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

describe('US4 atomicidade e concorrência de combo (T034; REQ-AGD-024; SC-008)', () => {
  it('50 reservas simultâneas de combo produzem exatamente 1 sucesso; falha injetada na 2ª etapa não deixa nenhuma célula ou ocupação', async () => {
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const comboId = newId();
    const proId = newId();

    env.state.businesses.push({
      business_id: businessId,
      state: 'published',
      vertical_code: 'beauty',
      cluster: 'A',
      category: 'Estética',
      health_restrictions: false,
      price_display: 'public',
      branches: [{ branch_id: branchId, name: 'Matriz', timezone: 'America/Sao_Paulo', state: 'active' }],
    });
    env.state.combos.set(comboId, {
      combo_version_id: newId(),
      professional_rule: 'same_for_all',
      gap_min: 10,
      steps: [
        { position: 1, service_id: newId(), service_version_id: newId(), duration_min: 30, prep_min: 5, cleanup_min: 0 },
        { position: 2, service_id: newId(), service_version_id: newId(), duration_min: 45, prep_min: 0, cleanup_min: 10 },
      ],
    });
    env.state.eligibleByBranchItem.set(`${branchId}:combo:${comboId}`, [
      { professional_id: proId, person_id: null, display_name: 'Pro Combo', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
    ]);
    env.state.workIntervalsByProBranch.set(`${proId}:${branchId}`, {
      version: 'v1',
      intervals: [{ start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T21:00:00.000Z' }],
    });

    const tenantDb = env.spaces.tenant(tenantId);
    const now = () => new Date('2026-08-01T10:00:00.000Z');

    // Falha injetada logo após inserir etapa 1 → rollback integral (0 ocupações, 0 células)
    await expect(
      createOccupancy(
        { tenant: tenantDb, ports: env.ports, getRedis: async () => env.redis, now, failAfterStepIndex: 1 },
        {
          tenantId,
          branch_id: branchId,
          item_kind: 'combo',
          item_id: comboId,
          professional_id: proId,
          start: '2026-08-10T13:00:00.000Z',
          origin: 'consumer_app',
          kind: 'hold',
          correlationId: newId(),
        },
      ),
    ).rejects.toThrow('injected_step_failure');

    expect(await tenantDb.selectFrom('scheduling_occupancy').selectAll().execute()).toHaveLength(0);
    expect(await tenantDb.selectFrom('scheduling_occupancy_cell').selectAll().execute()).toHaveLength(0);

    // 50 requisições concorrentes de combo
    const race = await Promise.allSettled(
      Array.from({ length: 50 }, () =>
        createOccupancy(
          { tenant: tenantDb, ports: env.ports, getRedis: async () => env.redis, now },
          {
            tenantId,
            branch_id: branchId,
            item_kind: 'combo',
            item_id: comboId,
            professional_id: proId,
            start: '2026-08-10T13:00:00.000Z',
            origin: 'consumer_web',
            kind: 'definitive',
            appointment_id: newId(),
            correlationId: newId(),
          },
        ),
      ),
    );
    const wins = race.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof createOccupancy>>> => r.status === 'fulfilled');
    expect(wins).toHaveLength(1);
    expect(wins[0]!.value.steps).toHaveLength(2);
    expect(race.filter((r) => r.status === 'rejected')).toHaveLength(49);
  });
});

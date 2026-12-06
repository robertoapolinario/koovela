import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { createOccupancy } from '../occupancy/write.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: false });
});
afterAll(async () => env?.stop());

describe('US7 detecção cross-tenant por pessoa (T049; REQ-AGD-061; C6)', () => {
  it('aceita ocupação da mesma pessoa em dois tenants diferentes e emite scheduling.cross_tenant_conflict.detected.v1 sem bloquear', async () => {
    const tenantA = await env.provision();
    const tenantB = await env.provision();
    const personId = newId();
    const now = () => new Date('2026-08-01T10:00:00.000Z');

    const setupTenant = (proId: string, branchId: string, serviceId: string, businessId: string) => {
      env.state.businesses.push({
        business_id: businessId,
        state: 'published',
        vertical_code: 'hair',
        cluster: 'A',
        category: 'Cabelo',
        health_restrictions: false,
        price_display: 'public',
        branches: [{ branch_id: branchId, name: 'Filial', timezone: 'America/Sao_Paulo', state: 'active' }],
      });
      env.state.services.set(serviceId, {
        service_id: serviceId,
        service_version_id: newId(),
        duration_min: 60,
        prep_min: 0,
        cleanup_min: 0,
      });
      env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
        { professional_id: proId, person_id: personId, display_name: 'Mesma Pessoa', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
      ]);
      env.state.workIntervalsByProBranch.set(`${proId}:${branchId}`, {
        version: 'v1',
        intervals: [{ start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T20:00:00.000Z' }],
      });
    };

    const proA = newId();
    const brA = newId();
    const svcA = newId();
    setupTenant(proA, brA, svcA, newId());

    const proB = newId();
    const brB = newId();
    const svcB = newId();
    setupTenant(proB, brB, svcB, newId());

    // Ocupação 1 no tenant A (14:00..15:00Z)
    const occA = await createOccupancy(
      { tenant: env.spaces.tenant(tenantA), projections: env.spaces.projections, ports: env.ports, getRedis: async () => null, now },
      {
        tenantId: tenantA,
        branch_id: brA,
        item_kind: 'service',
        item_id: svcA,
        professional_id: proA,
        start: '2026-08-10T14:00:00.000Z',
        origin: 'staff_panel',
        kind: 'definitive',
        appointment_id: newId(),
        correlationId: newId(),
      },
    );

    // Ocupação 2 no tenant B (14:30..15:30Z): aceita sem bloqueio (C6), mas emite aviso cross-tenant
    const occB = await createOccupancy(
      { tenant: env.spaces.tenant(tenantB), projections: env.spaces.projections, ports: env.ports, getRedis: async () => null, now },
      {
        tenantId: tenantB,
        branch_id: brB,
        item_kind: 'service',
        item_id: svcB,
        professional_id: proB,
        start: '2026-08-10T14:30:00.000Z',
        origin: 'staff_panel',
        kind: 'definitive',
        appointment_id: newId(),
        correlationId: newId(),
      },
    );
    expect(occB.occupancy_id).toBeTruthy();

    const outboxB = await env.spaces.tenant(tenantB).selectFrom('scheduling_outbox').selectAll().execute();
    const conflictEvent = outboxB.find((r) => r.event_type === 'scheduling.cross_tenant_conflict.detected.v1');
    expect(conflictEvent).toBeDefined();
    const payload = typeof conflictEvent!.payload === 'string' ? JSON.parse(conflictEvent!.payload) : conflictEvent!.payload;
    expect(payload.data).toMatchObject({
      person_id: personId,
      overlap_start: '2026-08-10T14:30:00.000Z',
      overlap_end: '2026-08-10T15:00:00.000Z',
      tenants: expect.arrayContaining([
        { tenant_id: tenantA, occupancy_id: occA.occupancy_id },
        { tenant_id: tenantB, occupancy_id: occB.occupancy_id },
      ]),
    });
  });
});

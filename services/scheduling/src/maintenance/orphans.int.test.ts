import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { schemaNameFor, uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { publishBranchAvailabilitySummary } from '../availability/summary.ts';
import { checkDoubleBookingInvariants } from '../invariants/double-booking-check.ts';
import { checkAndRepairOrphanCells, dropReleasedOldPartitions, ensureFuturePartitions } from './partitions.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: false });
});
afterAll(async () => env?.stop());

describe('manutenção de partições/órfãs (T055), invariantes (T058) e resumo da vitrine (T059)', () => {
  it('cria partições futuras, remove partições antigas liberadas e repara células órfãs', async () => {
    const tenantId = await env.provision();
    const schema = schemaNameFor(tenantId);
    const tenantDb = env.spaces.tenant(tenantId);

    // T055: garante partições futuras além de 2028-06
    const created = await ensureFuturePartitions(env.root, schema, 36, new Date('2026-08-01T00:00:00.000Z'));
    expect(created.length).toBeGreaterThan(0);

    // Dropa partição antiga vazia
    const dropped = await dropReleasedOldPartitions(env.root, tenantDb, schema, new Date('2026-03-01T00:00:00.000Z'));
    expect(dropped).toContain('p202601');

    // Simula células órfãs em scheduling_occupancy_cell e scheduling_resource_cell (sem linha em scheduling_occupancy)
    const fakeOccId = uuidToBin(newId());
    const proBin = uuidToBin(newId());
    const resBin = uuidToBin(newId());
    await tenantDb
      .insertInto('scheduling_occupancy_cell')
      .values({ professional_id: proBin, cell_start: new Date('2026-08-10T13:00:00.000Z'), occupancy_id: fakeOccId })
      .execute();
    await tenantDb
      .insertInto('scheduling_resource_cell')
      .values({ resource_id: resBin, cell_start: new Date('2026-08-10T13:00:00.000Z'), occupancy_id: fakeOccId })
      .execute();

    const repair = await checkAndRepairOrphanCells(tenantDb);
    expect(repair.orphanProfCellsRemoved).toBe(1);
    expect(repair.orphanResourceCellsRemoved).toBe(1);
  });

  it('T058: detecta sobreposição forçada em banco e publica scheduling.double_booking.detected.v1', async () => {
    const tenantId = await env.provision();
    const tenantDb = env.spaces.tenant(tenantId);
    const proBin = uuidToBin(newId());
    const bizBin = uuidToBin(newId());
    const brBin = uuidToBin(newId());

    await tenantDb
      .insertInto('scheduling_occupancy')
      .values([
        {
          occupancy_id: uuidToBin(newId()),
          parent_occupancy_id: null,
          business_id: bizBin,
          branch_id: brBin,
          professional_id: proBin,
          person_id: null,
          resource_id: null,
          item_kind: 'service',
          item_id: null,
          service_version_id: null,
          subject_id: null,
          duration_rule_version_id: null,
          protected_start: new Date('2026-08-10T13:00:00Z'),
          protected_end: new Date('2026-08-10T14:00:00Z'),
          shown_start: new Date('2026-08-10T13:00:00Z'),
          shown_end: new Date('2026-08-10T14:00:00Z'),
          kind: 'definitive',
          expires_at: null,
          origin: 'staff_panel',
          appointment_id: null,
          step_index: null,
          consumer_id: null,
          override_reason: null,
          created_by: null,
          granularity: 'cells',
        },
        {
          occupancy_id: uuidToBin(newId()),
          parent_occupancy_id: null,
          business_id: bizBin,
          branch_id: brBin,
          professional_id: proBin,
          person_id: null,
          resource_id: null,
          item_kind: 'service',
          item_id: null,
          service_version_id: null,
          subject_id: null,
          duration_rule_version_id: null,
          protected_start: new Date('2026-08-10T13:30:00Z'),
          protected_end: new Date('2026-08-10T14:30:00Z'),
          shown_start: new Date('2026-08-10T13:30:00Z'),
          shown_end: new Date('2026-08-10T14:30:00Z'),
          kind: 'definitive',
          expires_at: null,
          origin: 'staff_panel',
          appointment_id: null,
          step_index: null,
          consumer_id: null,
          override_reason: null,
          created_by: null,
          granularity: 'cells',
        },
      ])
      .execute();

    const violations = await checkDoubleBookingInvariants(tenantDb, tenantId);
    expect(violations).toHaveLength(1);
    const evs = await tenantDb.selectFrom('scheduling_outbox').select('event_type').execute();
    expect(evs.some((e) => e.event_type === 'scheduling.double_booking.detected.v1')).toBe(true);
  });

  it('T059: publica resumo de disponibilidade scheduling.availability_summary.changed.v1 por filial', async () => {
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
      { professional_id: proId, person_id: null, display_name: 'Pro Resumo', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
    ]);
    env.state.workIntervalsByProBranch.set(`${proId}:${branchId}`, {
      version: 'v1',
      intervals: [{ start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T15:00:00.000Z' }],
    });

    const summary = await publishBranchAvailabilitySummary(
      { tenant: env.spaces.tenant(tenantId), ports: env.ports, now: () => new Date('2026-08-10T09:00:00.000Z') },
      { tenantId, branchId, representativeItem: { kind: 'service', id: serviceId }, correlationId: newId() },
    );
    expect(summary.available_today).toBe(true);
    expect(summary.slots_next_7d).toBeGreaterThan(0);

    const out = await env.spaces.tenant(tenantId).selectFrom('scheduling_outbox').select('event_type').execute();
    expect(out.some((o) => o.event_type === 'scheduling.availability_summary.changed.v1')).toBe(true);
  });
});

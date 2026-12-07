import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { currentTenant } from '@koovela/platform-tenancy';
import { assertIsolation, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import { GW_TOKEN, ownerCaller, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from './__tests__/scheduling-env.ts';
import { testNoteCrypto } from './crypto.ts';
import { registerSchedulingIsolationCases } from './isolation.cases.ts';
import { createManualAppointment } from './manual/manual.ts';
import { createOccupancy } from './occupancy/write.ts';
import { schedulingPlugin } from './plugin.ts';

let env: SchedulingEnv;
let app: FastifyInstance;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: false });
  const { a, b } = isolationTenants();
  await env.provision(a.tenant_id);
  await env.provision(b.tenant_id);

  app = Fastify({ genReqId: () => newId() });
  await app.register(schedulingPlugin, {
    db: env.spaces.platform,
    spaces: env.spaces,
    ports: env.ports,
    redis: async () => null,
    crypto: testNoteCrypto(),
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
    releaseOn: () => true,
    releaseAppointmentsOn: () => true,
    now: () => new Date('2026-08-01T10:00:00.000Z'),
  });

  registerSchedulingIsolationCases({
    app,
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
    async seedScheduling() {
      const tid = currentTenant() as string;
      const businessId = newId();
      const branchId = newId();
      const serviceId = newId();
      const professionalId = newId();
      const svId = newId();
      const consumerId = newId();

      const prev = env.state.businessesByTenant.get(tid) ?? [];
      env.state.businessesByTenant.set(tid, [
        ...prev,
        {
          business_id: businessId,
          state: 'published',
          vertical_code: 'nails',
          cluster: 'A',
          category: 'Manicure',
          health_restrictions: false,
          price_display: 'public',
          branches: [{ branch_id: branchId, name: 'Unidade', timezone: 'America/Sao_Paulo', state: 'active' }],
        },
      ]);
      env.state.services.set(serviceId, {
        service_id: serviceId,
        service_version_id: svId,
        duration_min: 30,
        prep_min: 0,
        cleanup_min: 0,
      });
      env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
        { professional_id: professionalId, person_id: null, display_name: 'Pro Iso', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
      ]);
      env.state.workIntervalsByProBranch.set(`${professionalId}:${branchId}`, {
        version: 'v1',
        intervals: [{ start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T20:00:00.000Z' }],
      });

      const occ = await createOccupancy(
        {
          tenant: env.spaces.tenant(tid),
          ports: env.ports,
          getRedis: async () => null,
          now: () => new Date('2026-08-01T10:00:00.000Z'),
        },
        {
          tenantId: tid,
          branch_id: branchId,
          item_kind: 'service',
          item_id: serviceId,
          professional_id: professionalId,
          start: '2026-08-10T13:00:00.000Z',
          origin: 'staff_panel',
          kind: 'hold',
          correlationId: newId(),
        },
      );

      const appt = await createManualAppointment(
        {
          tenant: env.spaces.tenant(tid),
          projections: env.spaces.projections,
          ports: env.ports,
          noteCrypto: testNoteCrypto(),
          getRedis: async () => null,
          now: () => new Date('2026-08-01T10:00:00.000Z'),
        },
        {
          tenantId: tid,
          caller: ownerCaller(tid),
          branchId,
          itemKind: 'service',
          itemId: serviceId,
          professionalId,
          startIso: '2026-08-10T15:00:00.000Z',
          consumerId,
          note: 'Nota isolada',
          correlationId: newId(),
        },
      );

      return { tenantId: tid, businessId, branchId, serviceId, professionalId, occupancyId: occ.occupancy_id, appointmentId: appt.appointment_id, consumerId };
    },
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

describe('isolamento multi-tenant do scheduling (specs 008 e 009)', () => {
  it('recurso do tenant B responde 404 para o tenant A em todas as rotas registradas', async () => {
    expect(isolationCases().filter((c) => c.domain === 'scheduling').length).toBeGreaterThanOrEqual(10);
    const results = await runIsolationMatrix();
    assertIsolation(results);
  });
});

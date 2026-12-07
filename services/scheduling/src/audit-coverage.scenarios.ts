import { readAuditOutbox, type AuditCoverage, type AuditHarness } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { ownerCaller, startSchedulingEnv, type SchedulingEnv } from './__tests__/scheduling-env.ts';
import { changeAppointmentProfessional } from './agenda/commands.ts';
import { updateSchedulingSettings } from './availability/settings.ts';
import { testNoteCrypto } from './crypto.ts';
import { createManualAppointment } from './manual/manual.ts';

interface Harness extends AuditHarness {
  readonly env: SchedulingEnv;
  readonly tenant: string;
  readonly businessId: string;
}

export const auditCoverage: AuditCoverage<Harness> = {
  async setup() {
    const env = await startSchedulingEnv({ withRedis: false });
    const tenant = await env.provision();
    return {
      env,
      tenant,
      businessId: newId(),
      auditRecords: () => readAuditOutbox(env.spaces.tenant(tenant), 'scheduling'),
      stop: () => env.stop(),
    };
  },
  scenarios: {
    async 'scheduling.settings.update'(h) {
      await updateSchedulingSettings(
        { tenant: h.env.spaces.tenant(h.tenant) },
        ownerCaller(h.tenant),
        { business_id: h.businessId, slot_grid_min: 30, min_lead_min: 60 },
      );
    },
    async 'scheduling.appointment.reassign'(h) {
      const branchId = newId();
      const serviceId = newId();
      const pro1 = newId();
      const pro2 = newId();
      const consumerId = newId();
      const startIso = '2026-08-10T12:00:00.000Z';

      h.env.state.businesses.push({
        business_id: h.businessId,
        name: 'Salão Teste',
        slug: 'salao-teste',
        state: 'published',
        vertical_code: 'beauty',
        cluster: 'beauty',
        category: 'hair',
        health_restrictions: false,
        price_display: 'public',
        branches: [{ branch_id: branchId, name: 'Matriz', timezone: 'America/Sao_Paulo', state: 'active' }],
      });
      h.env.state.branchHours.set(branchId, {
        timezone: 'America/Sao_Paulo',
        version: 1,
        weekly: [{ weekday: 1, intervals: [{ start: '08:00', end: '18:00' }] }],
        exceptions: [],
      });
      h.env.state.services.set(serviceId, {
        service_id: serviceId,
        service_version_id: newId(),
        branch_price_version_id: newId(),
        name: 'Corte',
        duration_min: 30,
        prep_min: 0,
        cleanup_min: 0,
        price_kind: 'fixed',
        price: { amount_cents: 5000n, currency: 'BRL' },
        visibility: 'public',
      });
      h.env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
        { professional_id: pro1, person_id: null, display_name: 'Ana', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
        { professional_id: pro2, person_id: null, display_name: 'Bia', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
      ]);
      for (const p of [pro1, pro2]) {
        h.env.state.workIntervalsByProBranch.set(`${p}:${branchId}`, {
          version: 'v1',
          intervals: [{ start: '2026-08-10T11:00:00.000Z', end: '2026-08-10T18:00:00.000Z' }],
        });
      }

      const caller = ownerCaller(h.tenant);
      const appt = await createManualAppointment(
        {
          tenant: h.env.spaces.tenant(h.tenant),
          projections: h.env.spaces.projections,
          ports: h.env.ports,
          noteCrypto: testNoteCrypto(),
          getRedis: async () => null,
        },
        {
          tenantId: h.tenant,
          caller,
          branchId,
          itemKind: 'service',
          itemId: serviceId,
          professionalId: pro1,
          startIso,
          consumerId,
          correlationId: newId(),
        },
      );

      await changeAppointmentProfessional(
        {
          tenant: h.env.spaces.tenant(h.tenant),
          projections: h.env.spaces.projections,
          ports: h.env.ports,
          getRedis: async () => null,
        },
        {
          tenantId: h.tenant,
          caller,
          appointmentId: appt.appointment_id,
          professionalId: pro2,
          reason: 'ajuste_escala',
          correlationId: newId(),
        },
      );
    },
  },
};

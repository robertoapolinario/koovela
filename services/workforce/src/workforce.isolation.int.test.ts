import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { currentTenant, uuidToBin } from '@koovela/platform-tenancy';
import { assertIsolation, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import { GW_TOKEN, ownerCaller, startWorkforceEnv, SVC_TOKEN, type WorkforceEnv } from './__tests__/workforce-env.ts';
import { workforcePlugin } from './plugin.ts';
import { registerWorkforceIsolationCases } from './isolation.cases.ts';
import { createProfessional } from './professionals/professionals.ts';
import { createSchedule } from './schedules/schedules.ts';
import { createTimeOff } from './time-off/time-off.ts';
import { upsertCommissionRule } from './commission/commission.ts';

let env: WorkforceEnv;
let app: FastifyInstance;

beforeAll(async () => {
  env = await startWorkforceEnv();
  const { a, b } = isolationTenants();
  await env.provision(a.tenant_id);
  await env.provision(b.tenant_id);
  app = Fastify({ genReqId: () => newId() });
  await app.register(workforcePlugin, {
    db: env.spaces.platform,
    spaces: env.spaces,
    ports: env.ports,
    store: env.store,
    cdnBaseUrl: 'https://cdn.koovela.com',
    maxBytes: 5_000_000,
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
    releaseOn: () => true,
  });

  registerWorkforceIsolationCases({
    app,
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
    async seedWorkforce() {
      const tid = currentTenant() as string;
      const { businessId, branchIds } = await env.seedBusiness(tid);
      const branchId = branchIds[0]!;
      const c = ownerCaller(tid);
      const pro = await createProfessional(
        { tenant: env.spaces.tenant(tid), ports: env.ports },
        c,
        { business_id: businessId, branch_ids: [branchId], display_name: 'Isolamento', engagement_kind: 'commissioned', start_date: '2026-07-01' },
      );
      const sched = await createSchedule(
        { tenant: env.spaces.tenant(tid), ports: env.ports },
        c,
        pro.professional_id,
        { branch_id: branchId, valid_from: '2026-07-06', intervals: [{ weekday: 1, start: '09:00', end: '17:00' }] },
      );
      const proAcc = newId();
      await env.spaces.tenant(tid).updateTable('workforce_professional').set({ person_id: uuidToBin(proAcc) }).where('professional_id', '=', uuidToBin(pro.professional_id)).execute();
      const to = await createTimeOff(
        { tenant: env.spaces.tenant(tid), ports: env.ports },
        { ...ownerCaller(tid, proAcc), roles: ['professional'], branchScope: [branchId] },
        { starts_at: '2026-08-10T12:00:00Z', ends_at: '2026-08-10T16:00:00Z', kind: 'day_off' },
      );
      const rule = await upsertCommissionRule(
        { tenant: env.spaces.tenant(tid), ports: env.ports },
        c,
        { business_id: businessId, level: 'business', rate_bps: 3000 },
      );
      return {
        businessId,
        branchId,
        professionalId: pro.professional_id,
        scheduleId: sched.schedule!.schedule_id,
        timeOffId: to.time_off_id,
        ruleId: rule.rule_id,
      };
    },
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

describe('isolamento multi-tenant do workforce (spec 007)', () => {
  it('recurso do tenant B responde 404 para o tenant A em todas as rotas registradas', async () => {
    expect(isolationCases().filter((c) => c.domain === 'workforce').length).toBeGreaterThanOrEqual(10);
    const results = await runIsolationMatrix();
    assertIsolation(results);
  });
});

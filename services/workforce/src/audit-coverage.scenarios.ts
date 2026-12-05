import { readAuditOutbox, type AuditCoverage, type AuditHarness } from '@koovela/platform-audit';
import { uuidToBin } from '@koovela/platform-tenancy';
import { ownerCaller, startWorkforceEnv, type WorkforceEnv } from './__tests__/workforce-env.ts';
import { createProfessional, endEngagement, updateProfessional } from './professionals/professionals.ts';
import { createSchedule } from './schedules/schedules.ts';
import { createTimeOff, decideTimeOff } from './time-off/time-off.ts';
import { progressSwap, proposeSwap } from './swaps/swaps.ts';
import { setCommissionSettings, upsertCommissionRule } from './commission/commission.ts';
import { newId } from '@koovela/platform-outbox';

interface Harness extends AuditHarness {
  readonly env: WorkforceEnv;
  readonly tenant: string;
  readonly businessId: string;
  readonly branchId: string;
}

export const auditCoverage: AuditCoverage<Harness> = {
  async setup() {
    const env = await startWorkforceEnv();
    const tenant = await env.provision();
    const { businessId, branchIds } = await env.seedBusiness(tenant);
    return {
      env,
      tenant,
      businessId,
      branchId: branchIds[0]!,
      auditRecords: () => readAuditOutbox(env.spaces.tenant(tenant), 'workforce'),
      stop: () => env.stop(),
    };
  },
  scenarios: {
    async 'workforce.professional.create'(h) {
      await createProfessional(
        { tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports },
        ownerCaller(h.tenant),
        { business_id: h.businessId, branch_ids: [h.branchId], display_name: 'Ana Auditoria', engagement_kind: 'commissioned', start_date: '2026-07-01' },
      );
    },
    async 'workforce.professional.update'(h) {
      const c = ownerCaller(h.tenant);
      const pro = await createProfessional(
        { tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports },
        c,
        { business_id: h.businessId, branch_ids: [h.branchId], display_name: 'Bruno Auditoria', engagement_kind: 'pj', start_date: '2026-07-01' },
      );
      await updateProfessional({ tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports }, c, pro.professional_id, { display_name: 'Bruno Atualizado' });
    },
    async 'workforce.schedule.update'(h) {
      const c = ownerCaller(h.tenant);
      const pro = await createProfessional(
        { tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports },
        c,
        { business_id: h.businessId, branch_ids: [h.branchId], display_name: 'Carla Escala', engagement_kind: 'clt', start_date: '2026-07-01' },
      );
      await createSchedule(
        { tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports },
        c,
        pro.professional_id,
        { branch_id: h.branchId, valid_from: '2026-07-06', intervals: [{ weekday: 1, start: '09:00', end: '17:00' }] },
      );
    },
    async 'workforce.time_off.decide'(h) {
      const owner = ownerCaller(h.tenant);
      const proAcc = newId();
      const pro = await createProfessional(
        { tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports },
        owner,
        { business_id: h.businessId, branch_ids: [h.branchId], display_name: 'Diego Folga', engagement_kind: 'commissioned', start_date: '2026-07-01' },
      );
      await h.env.spaces.tenant(h.tenant).updateTable('workforce_professional').set({ person_id: uuidToBin(proAcc) }).where('professional_id', '=', uuidToBin(pro.professional_id)).execute();
      const req = await createTimeOff(
        { tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports },
        { ...ownerCaller(h.tenant, proAcc), roles: ['professional'], branchScope: [h.branchId] },
        { starts_at: '2026-08-10T12:00:00.000Z', ends_at: '2026-08-10T18:00:00.000Z', kind: 'day_off', reason: 'Privado' },
      );
      await decideTimeOff({ tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports }, owner, req.time_off_id, { decision: 'approve' });
    },
    async 'workforce.swap.progress'(h) {
      const owner = ownerCaller(h.tenant);
      const aAcc = newId();
      const bAcc = newId();
      const p1 = await createProfessional(
        { tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports },
        owner,
        { business_id: h.businessId, branch_ids: [h.branchId], display_name: 'Troca Um', engagement_kind: 'commissioned', start_date: '2026-07-01' },
      );
      const p2 = await createProfessional(
        { tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports },
        owner,
        { business_id: h.businessId, branch_ids: [h.branchId], display_name: 'Troca Dois', engagement_kind: 'commissioned', start_date: '2026-07-01' },
      );
      await h.env.spaces.tenant(h.tenant).updateTable('workforce_professional').set({ person_id: uuidToBin(aAcc) }).where('professional_id', '=', uuidToBin(p1.professional_id)).execute();
      await h.env.spaces.tenant(h.tenant).updateTable('workforce_professional').set({ person_id: uuidToBin(bAcc) }).where('professional_id', '=', uuidToBin(p2.professional_id)).execute();
      const sw = await proposeSwap(
        { tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports },
        { ...ownerCaller(h.tenant, aAcc), roles: ['professional'], branchScope: [h.branchId] },
        { branch_id: h.branchId, peer_id: p2.professional_id, date_a: '2026-08-03', date_b: '2026-08-04' },
      );
      await progressSwap({ tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports }, { ...ownerCaller(h.tenant, bAcc), roles: ['professional'], branchScope: [h.branchId] }, sw.swap_id, 'accept');
    },
    async 'workforce.commission.settings.update'(h) {
      await setCommissionSettings(
        { tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports },
        ownerCaller(h.tenant),
        { business_id: h.businessId, base: 'full', deduct_payment_fees: true },
      );
    },
    async 'workforce.commission.rule.update'(h) {
      await upsertCommissionRule(
        { tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports },
        ownerCaller(h.tenant),
        { business_id: h.businessId, level: 'business', rate_bps: 4500 },
      );
    },
    async 'workforce.engagement.end'(h) {
      const c = ownerCaller(h.tenant);
      const pro = await createProfessional(
        { tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports },
        c,
        { business_id: h.businessId, branch_ids: [h.branchId], display_name: 'Erika Fim', engagement_kind: 'pj', start_date: '2026-07-01' },
      );
      await endEngagement({ tenant: h.env.spaces.tenant(h.tenant), ports: h.env.ports }, c, pro.professional_id, { end_date: '2026-08-31' });
    },
  },
};

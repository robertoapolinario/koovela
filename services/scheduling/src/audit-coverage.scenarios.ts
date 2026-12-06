import { readAuditOutbox, type AuditCoverage, type AuditHarness } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { ownerCaller, startSchedulingEnv, type SchedulingEnv } from './__tests__/scheduling-env.ts';
import { updateSchedulingSettings } from './availability/settings.ts';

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
  },
};

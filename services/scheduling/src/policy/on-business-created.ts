import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { getVerticalPolicyTemplate } from '../../seeds/policy-templates.ts';
import { createPolicyVersion, getActivePolicyVersionAt } from './versions.ts';

export const policyBusinessCreatedTopology: Topology = {
  exchange: 'tenancy.events',
  queue: 'scheduling.policy.business_created',
  bindings: ['tenancy.business.changed'],
  dlq: 'scheduling.policy.business_created.dlq',
};

export function policyBusinessCreatedConsumer(spaces: () => SchedulingSpaces) {
  return {
    topology: policyBusinessCreatedTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const d = (env.data ?? {}) as Record<string, unknown>;
      const businessId = typeof d.business_id === 'string' ? d.business_id : undefined;
      const change = typeof d.change === 'string' ? d.change : 'created';
      if (!env.tenant_id || !businessId || change !== 'created') return 'ignored';

      const tenant = spaces().tenant(env.tenant_id);
      const inserted = await tenant
        .insertInto('scheduling_inbox')
        .values({ consumer: 'scheduling.policy.business_created', event_id: env.event_id })
        .ignore()
        .executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';

      const existing = await getActivePolicyVersionAt(tenant, businessId, new Date());
      if (existing) return 'already_exists';

      const verticalKind =
        d.vertical_kind === 'health' || d.price_display === 'never'
          ? 'health'
          : d.vertical_kind === 'beauty'
            ? 'beauty'
            : 'other';
      const tpl = getVerticalPolicyTemplate(verticalKind);

      await createPolicyVersion(tenant, {
        tenantId: env.tenant_id,
        businessId,
        authorId: businessId,
        authorProfile: 'system',
        ip: '0.0.0.0',
        requestId: env.event_id,
        correlationId: env.correlation_id ?? env.event_id,
        freeCancelHours: tpl.free_cancel_hours,
        freeRescheduleHours: tpl.free_reschedule_hours,
        rescheduleLimit: tpl.reschedule_limit,
        lateCancelFeePct: tpl.late_cancel_fee_pct,
        noShowFeePct: tpl.no_show_fee_pct,
        graceMinutes: tpl.grace_minutes,
        blockAppCancelOutsideWindow: tpl.block_app_cancel_outside_window,
        feeForm: tpl.fee_form,
        depositKind: 'percent',
        depositValue: 0n,
        depositPaymentMinutes: 10,
        requireDepositAfterNoShows: null,
        serviceDepositModes: [],
        exceptions: [],
        validFrom: new Date(),
        isHealth: verticalKind === 'health',
      });

      return 'applied';
    },
  };
}

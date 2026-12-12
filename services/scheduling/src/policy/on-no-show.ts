import { evaluatePolicy } from '@koovela/domain-policy';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { SCHEDULING_EXCHANGE } from '../domain.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { decrementNoShowCounter, getNoShowCounter, incrementNoShowCounter } from './counter.ts';
import { applyPolicyFee, revertPolicyFee } from './fees.ts';
import { getActivePolicyVersionAt } from './versions.ts';

export const policyNoShowTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: 'scheduling.policy.no_show',
  bindings: ['scheduling.appointment.state_changed'],
  dlq: 'scheduling.policy.no_show.dlq',
};

export function policyNoShowConsumer(spaces: () => SchedulingSpaces) {
  return {
    topology: policyNoShowTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const d = (env.data ?? {}) as Record<string, unknown>;
      const appointmentId = typeof d.appointment_id === 'string' ? d.appointment_id : undefined;
      const fromState = typeof d.from_state === 'string' ? d.from_state : undefined;
      const toState = typeof d.to_state === 'string' ? d.to_state : undefined;
      if (!(env.tenant_id as string) || !appointmentId || !toState) return 'ignored';

      const isNoShow = toState === 'NO_SHOW';
      const isCorrection = fromState === 'NO_SHOW' && toState === 'CONFIRMADO';
      if (!isNoShow && !isCorrection) return 'ignored';

      const tenant = spaces().tenant((env.tenant_id as string));
      const inserted = await tenant
        .insertInto('scheduling_inbox')
        .values({ consumer: 'scheduling.policy.no_show', event_id: env.event_id })
        .ignore()
        .executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';

      const appt = await tenant
        .selectFrom('scheduling_appointment')
        .selectAll()
        .where('appointment_id', '=', uuidToBin(appointmentId))
        .executeTakeFirst();
      if (!appt) return 'not_found';

      const now = new Date();
      const businessId = binToUuid(appt.business_id);
      const branchId = binToUuid(appt.branch_id);
      const consumerId = binToUuid(appt.consumer_id);

      if (isCorrection) {
        await tenant.transaction().execute(async (trx) => {
          await revertPolicyFee(trx, {
            tenantId: (env.tenant_id as string),
            appointmentId,
            reason: 'Correção de não comparecimento',
            actorId: env.actor?.id ?? businessId,
            correlationId: env.correlation_id ?? env.event_id,
          });
          await decrementNoShowCounter(trx, businessId, consumerId, now);
        });
        return 'reverted';
      }

      const policyVer = await getActivePolicyVersionAt(tenant, businessId, now);

      await tenant.transaction().execute(async (trx) => {
        await incrementNoShowCounter(trx, businessId, consumerId, now);
        if (!policyVer) return;
        const counter = await getNoShowCounter(trx, businessId, consumerId, now);
        const ev = evaluatePolicy(
          policyVer,
          {
            appointment_id: appointmentId,
            service_id: binToUuid(appt.item_id),
            consumer_id: consumerId,
            start_at: new Date(appt.start_at),
            price_cents: BigInt(appt.price_snapshot_cents),
            deposit_paid_cents: 0n,
            reschedule_count: 0,
            is_package: false,
            is_health: false,
            health_deposit_cents: null,
          },
          now,
          {
            no_show_count_12m: counter.count_12m,
            has_recent_no_show_90d: counter.has_recent_90d,
            is_new_consumer: false,
          },
          'no_show',
        );
        if (ev.consequence.fee_cents > 0n) {
          await applyPolicyFee(trx, {
            tenantId: (env.tenant_id as string),
            appointmentId,
            businessId,
            branchId,
            consumerId,
            kind: 'no_show',
            amountCents: ev.consequence.fee_cents,
            form: ev.consequence.form,
            actorId: env.actor?.id ?? businessId,
            correlationId: env.correlation_id ?? env.event_id,
          });
        }
      });

      return 'applied';
    },
  };
}

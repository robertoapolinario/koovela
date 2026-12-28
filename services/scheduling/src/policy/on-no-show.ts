import type { Envelope, Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyPort } from '../clients/tenancy.ts';
import { SCHEDULING_EXCHANGE } from '../domain.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { policyConsequence, resolveBusinessHealth } from './consequence.ts';
import { decrementNoShowCounter, incrementNoShowCounter } from './counter.ts';
import { applyPolicyFee, revertPolicyFee } from './fees.ts';

export const policyNoShowTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: 'scheduling.policy.no_show',
  bindings: ['scheduling.appointment.no_show.v1', 'scheduling.appointment.no_show_reverted.v1'],
  dlq: 'scheduling.policy.no_show.dlq',
};

export function policyNoShowConsumer(
  spaces: () => SchedulingSpaces,
  tenancy?: () => TenancyPort | undefined,
) {
  return {
    topology: policyNoShowTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const d = (env.data ?? {}) as Record<string, unknown>;
      const appointmentId = typeof d.appointment_id === 'string' ? d.appointment_id : undefined;
      const fromState = typeof d.from_state === 'string' ? d.from_state : undefined;
      const toState = typeof d.to_state === 'string' ? d.to_state : undefined;
      const tenantId = env.tenant_id as string;
      if (!tenantId || !appointmentId) return 'ignored';

      const isCorrection =
        env.event_type === 'scheduling.appointment.no_show_reverted.v1' ||
        (fromState === 'NO_SHOW' && toState === 'CONFIRMADO');
      const isNoShow =
        !isCorrection && (env.event_type === 'scheduling.appointment.no_show.v1' || toState === 'NO_SHOW');
      if (!isNoShow && !isCorrection) return 'ignored';

      const tenant = spaces().tenant(tenantId);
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

      // Resolve saúde antes de gravar no inbox: se o cadastro falhar, o evento é reprocessado sem multa nem duplicata falsa.
      const health = isCorrection
        ? undefined
        : await resolveBusinessHealth(tenancy?.(), tenantId, businessId);

      const inserted = await tenant
        .insertInto('scheduling_inbox')
        .values({ consumer: 'scheduling.policy.no_show', event_id: env.event_id })
        .ignore()
        .executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';

      if (isCorrection) {
        await tenant.transaction().execute(async (trx) => {
          await revertPolicyFee(trx, {
            tenantId,
            appointmentId,
            reason: 'Correção de não comparecimento',
            actorId: env.actor?.id ?? businessId,
            correlationId: env.correlation_id ?? env.event_id,
          });
          await decrementNoShowCounter(trx, businessId, consumerId, now);
        });
        return 'reverted';
      }

      await tenant.transaction().execute(async (trx) => {
        await incrementNoShowCounter(trx, businessId, consumerId, now);
        const ev = await policyConsequence(trx, appt, now, 'no_show', health);
        if (!ev) return;
        const amountCents =
          ev.consequence.kind === 'health_deposit_retained'
            ? ev.consequence.retained_cents
            : ev.consequence.fee_cents;
        if (amountCents > 0n) {
          await applyPolicyFee(trx, {
            tenantId,
            appointmentId,
            businessId,
            branchId,
            consumerId,
            kind: 'no_show',
            amountCents,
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

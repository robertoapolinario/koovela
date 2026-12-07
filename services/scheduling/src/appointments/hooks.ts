import type { Envelope, Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import type { SchedulingPorts } from '../clients/index.ts';
import { SCHEDULING_EXCHANGE } from '../domain.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';

/**
 * Pontos de extensão reservados da spec 009 para specs futuras (T015, T062–T066):
 * - T062: conflito de bloqueio operacional (`scheduling.block.created.v1` → marca afetado `cause='block'`);
 * - T063: leitor de inscrições em turmas na mesma lista "Meus agendamentos" (`REQ-AGE-020`);
 * - T064: gancho `campaignOfferHook` no checkout/confirmação;
 * - T065: gancho `giftCardHook` no checkout/confirmação;
 * - T066: check-in/out por etapa de combo (`scheduling_appointment_step`).
 */
export const blockConflictTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: 'scheduling.affected.block_conflict',
  bindings: ['scheduling.block.created.v1'],
  dlq: 'scheduling.affected.block_conflict.dlq',
};

export function blockConflictConsumer(spaces: () => SchedulingSpaces) {
  return {
    topology: blockConflictTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const d = (env.data ?? {}) as Record<string, unknown>;
      const proId = typeof d.professional_id === 'string' ? d.professional_id : undefined;
      const startIso = typeof d.starts_at === 'string' ? d.starts_at : undefined;
      const endIso = typeof d.ends_at === 'string' ? d.ends_at : undefined;
      if (!env.tenant_id || !proId || !startIso || !endIso) return 'ignored';

      const tenant = spaces().tenant(env.tenant_id);
      const inserted = await tenant
        .insertInto('scheduling_inbox')
        .values({ consumer: 'scheduling.affected.block', event_id: env.event_id })
        .ignore()
        .executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';

      const conflicting = await tenant
        .selectFrom('scheduling_appointment')
        .select(['appointment_id'])
        .where('professional_id', '=', uuidToBin(proId))
        .where('state', '=', 'CONFIRMADO')
        .where('start_at', '<', new Date(endIso))
        .where('end_at', '>', new Date(startIso))
        .execute();

      const now = new Date();
      for (const c of conflicting) {
        await tenant
          .insertInto('scheduling_affected_appointment')
          .values({
            appointment_id: c.appointment_id,
            cause: 'block',
            detected_at: now,
            resolution: null,
            resolved_at: null,
          })
          .ignore()
          .execute();
      }
      return 'applied';
    },
  };
}

export async function listClassEnrollmentsHook(
  _projections: Kysely<SchedulingProjectionsDb>,
  _consumerId: string,
): Promise<readonly never[]> {
  return [];
}

export async function applyCampaignOfferHook(
  ports: SchedulingPorts,
  input: { readonly tenantId: string; readonly appointmentId: string; readonly offerId?: string | null; readonly consumerId: string },
): Promise<bigint> {
  if (!input.offerId || !ports.campaign?.redeemOffer) return 0n;
  const res = await ports.campaign
    .redeemOffer({
      tenantId: input.tenantId,
      appointmentId: input.appointmentId,
      offerId: input.offerId,
      consumerId: input.consumerId,
    })
    .catch(() => null);
  return res?.applied && res.discount_cents > 0n ? res.discount_cents : 0n;
}

export async function applyGiftCardHook(
  ports: SchedulingPorts,
  input: { readonly tenantId: string; readonly appointmentId: string; readonly code?: string | null; readonly amountCents: bigint },
): Promise<bigint> {
  if (!input.code || !ports.giftCard?.applyBalance) return 0n;
  const res = await ports.giftCard
    .applyBalance({
      tenantId: input.tenantId,
      appointmentId: input.appointmentId,
      code: input.code,
      amountCents: input.amountCents,
    })
    .catch(() => null);
  return res && res.applied_cents > 0n ? res.applied_cents : 0n;
}

export async function recordStepCheckInOut(
  trx: Transaction<SchedulingTenantDb>,
  input: { readonly appointmentId: string; readonly stepIndex: number; readonly action: 'check_in' | 'check_out'; readonly at: Date },
): Promise<void> {
  const col = input.action === 'check_in' ? { checked_in_at: input.at } : { checked_out_at: input.at };
  await trx
    .updateTable('scheduling_appointment_step')
    .set(col)
    .where('appointment_id', '=', uuidToBin(input.appointmentId))
    .where('step_index', '=', input.stepIndex)
    .execute();
}

export const _unusedBinToUuid = binToUuid;

import type { Kysely } from 'kysely';
import { z } from 'zod';

export const fraudActionChangedSchema = z.object({
  action_id: z.string().min(1),
  action_type: z.enum(['hold_payouts', 'block_payment_method']),
  status: z.enum(['active', 'reverted', 'expired']),
  target_id: z.string().min(1),
  previous_payee_state: z.enum(['under_review', 'active', 'rejected', 'blocked']).optional(),
  reason: z.string().optional(),
  occurred_at: z.string().optional(),
});

export type FraudActionChangedPayload = z.infer<typeof fraudActionChangedSchema>;

export interface FraudActionDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb?: Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb?: Kysely<any>;
}

export interface HandleFraudActionResult {
  readonly applied: boolean;
  readonly actionType: FraudActionChangedPayload['action_type'];
  readonly status: FraudActionChangedPayload['status'];
}

/**
 * Consumes `backoffice.fraud_action.changed` (Spec 021, T067):
 * - `hold_payouts` (`active`) -> `payments_payee.state = 'payouts_held'`
 * - `hold_payouts` (`reverted` | `expired`) -> restores previous payee state (defaults to `'active'`)
 * - `block_payment_method` (`active`) -> sets `payments_saved_card.blocked_at`
 * - `block_payment_method` (`reverted` | `expired`) -> clears `payments_saved_card.blocked_at = NULL`
 */
export async function handleFraudActionChanged(
  deps: FraudActionDeps,
  rawPayload: unknown,
): Promise<HandleFraudActionResult> {
  const payload = fraudActionChangedSchema.parse(rawPayload);
  const occurredAt = payload.occurred_at ? new Date(payload.occurred_at) : new Date();

  if (payload.action_type === 'hold_payouts') {
    if (!deps.tenantDb) {
      return { applied: false, actionType: payload.action_type, status: payload.status };
    }

    if (payload.status === 'active') {
      const res = await deps.tenantDb
        .updateTable('payments_payee')
        .set({ state: 'payouts_held' })
        .where((eb) =>
          eb.or([
            eb('id', '=', payload.target_id),
            eb('owner_ref', '=', payload.target_id),
            eb('owner_id', '=', payload.target_id),
          ]),
        )
        .where('state', 'in', ['active', 'under_review'])
        .executeTakeFirst();

      return {
        applied: Number(res.numUpdatedRows ?? 0n) > 0,
        actionType: payload.action_type,
        status: payload.status,
      };
    }

    const restoreState = payload.previous_payee_state ?? 'active';
    const res = await deps.tenantDb
      .updateTable('payments_payee')
      .set({ state: restoreState })
      .where((eb) =>
        eb.or([
            eb('id', '=', payload.target_id),
            eb('owner_ref', '=', payload.target_id),
            eb('owner_id', '=', payload.target_id),
          ]),
      )
      .where('state', '=', 'payouts_held')
      .executeTakeFirst();

    return {
      applied: Number(res.numUpdatedRows ?? 0n) > 0,
      actionType: payload.action_type,
      status: payload.status,
    };
  }

  // block_payment_method
  if (!deps.platformDb) {
    return { applied: false, actionType: payload.action_type, status: payload.status };
  }

  if (payload.status === 'active') {
    const res = await deps.platformDb
      .updateTable('payments_saved_card')
      .set({ blocked_at: occurredAt })
      .where((eb) =>
        eb.or([eb('id', '=', payload.target_id), eb('psp_card_token', '=', payload.target_id)]),
      )
      .where('blocked_at', 'is', null)
      .executeTakeFirst();

    return {
      applied: Number(res.numUpdatedRows ?? 0n) > 0,
      actionType: payload.action_type,
      status: payload.status,
    };
  }

  const res = await deps.platformDb
    .updateTable('payments_saved_card')
    .set({ blocked_at: null })
    .where((eb) =>
      eb.or([eb('id', '=', payload.target_id), eb('psp_card_token', '=', payload.target_id)]),
    )
    .where('blocked_at', 'is not', null)
    .executeTakeFirst();

  return {
    applied: Number(res.numUpdatedRows ?? 0n) > 0,
    actionType: payload.action_type,
    status: payload.status,
  };
}

import { addDaysIso, localDateIsoOf } from '@koovela/domain-time-grid';
import type { Kysely } from 'kysely';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { enqueueSchedulingEvent } from '../events.ts';
import { computeAvailability } from './free-slots.ts';

export interface BranchAvailabilitySummary {
  readonly branch_id: string;
  readonly next_free_slot_at: string | null;
  readonly available_today: boolean;
  readonly available_tomorrow: boolean;
  readonly slots_next_7d: number;
}

/**
 * Calcula e publica `scheduling.availability_summary.changed.v1` por filial (T059), usado pelo
 * worker periódico/reativo para alimentar a vitrine pública da fase 2 sem PII.
 */
export async function publishBranchAvailabilitySummary(
  deps: {
    readonly tenant: Kysely<SchedulingTenantDb>;
    readonly ports: SchedulingPorts;
    readonly cache?: FreeTimeCache | undefined;
    readonly now?: (() => Date) | undefined;
  },
  input: {
    readonly tenantId: string;
    readonly branchId: string;
    readonly representativeItem: { readonly kind: 'service' | 'combo'; readonly id: string };
    readonly correlationId: string;
  },
): Promise<BranchAvailabilitySummary> {
  const now = deps.now?.() ?? new Date();
  const summaries = await deps.ports.tenancy.getBusinessesSummary({ tenantId: input.tenantId });
  let timezone = 'America/Sao_Paulo';
  for (const biz of summaries) {
    const br = biz.branches.find((b) => b.branch_id === input.branchId);
    if (br?.timezone) {
      timezone = br.timezone;
      break;
    }
  }
  const todayIso = localDateIsoOf(now, timezone);
  const tomorrowIso = addDaysIso(todayIso, 1);

  const avail = await computeAvailability(deps, {
    tenantId: input.tenantId,
    branchId: input.branchId,
    itemKind: input.representativeItem.kind,
    itemId: input.representativeItem.id,
    fromDateIso: todayIso,
    days: 7,
    mode: 'consumer',
  });

  let availableToday = false;
  let availableTomorrow = false;
  let slotsNext7d = 0;
  let nextFreeSlotAt: string | null = null;

  for (const d of avail.days) {
    if (d.starts.length > 0) {
      slotsNext7d += d.starts.length;
      if (!nextFreeSlotAt) nextFreeSlotAt = d.starts[0]!.start;
      if (d.date === todayIso) availableToday = true;
      if (d.date === tomorrowIso) availableTomorrow = true;
    }
  }

  const summary: BranchAvailabilitySummary = {
    branch_id: input.branchId,
    next_free_slot_at: nextFreeSlotAt,
    available_today: availableToday,
    available_tomorrow: availableTomorrow,
    slots_next_7d: slotsNext7d,
  };

  await enqueueSchedulingEvent(
    deps.tenant,
    'scheduling.availability_summary.changed.v1',
    { ...summary },
    { tenantId: input.tenantId, actorType: 'system', actorId: 'availability-summary', correlationId: input.correlationId },
  );

  return summary;
}

import { localDateIsoOf } from '@koovela/domain-time-grid';
import type { Kysely } from 'kysely';
import { computeAvailability, resolveBranchContext } from '../availability/free-slots.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb } from '../db.ts';
import type { SlotAlternativeDto } from '../http/problem.ts';

/**
 * Calcula alternativas após `scheduling.slot_taken` (T025; REQ-AGD-025):
 * - até 3 horários livres mais próximos do mesmo profissional;
 * - e até 1 opção no mesmo horário com outro profissional elegível, quando houver.
 */
export async function findSlotAlternatives(
  deps: {
    readonly tenant: Kysely<SchedulingTenantDb>;
    readonly ports: SchedulingPorts;
    readonly cache?: FreeTimeCache | undefined;
    readonly now?: (() => Date) | undefined;
  },
  input: {
    readonly tenantId: string;
    readonly branchId: string;
    readonly itemKind: 'service' | 'combo';
    readonly itemId: string;
    readonly professionalId: string;
    readonly subjectId?: string | null | undefined;
    readonly requestedStart: Date;
    readonly mode: 'consumer' | 'staff';
  },
): Promise<SlotAlternativeDto[]> {
  try {
    const branchCtx = await resolveBranchContext(deps.ports, input.tenantId, input.branchId);
    const timezone = branchCtx?.branch.timezone ?? 'America/Sao_Paulo';
    const fromDateIso = localDateIsoOf(input.requestedStart, timezone);
    const targetMs = input.requestedStart.getTime();

    const avail = await computeAvailability(deps, {
      tenantId: input.tenantId,
      branchId: input.branchId,
      itemKind: input.itemKind,
      itemId: input.itemId,
      subjectId: input.subjectId ?? undefined,
      fromDateIso,
      days: 3,
      mode: input.mode,
    });

    const sameProCandidates: { start: string; dist: number }[] = [];
    let sameTimeOtherPro: SlotAlternativeDto | undefined;

    for (const day of avail.days) {
      for (const s of day.starts) {
        const ms = Date.parse(s.start);
        if (s.professional_ids.includes(input.professionalId) && ms !== targetMs) {
          sameProCandidates.push({ start: s.start, dist: Math.abs(ms - targetMs) });
        }
        if (!sameTimeOtherPro && ms === targetMs) {
          const other = s.professional_ids.find((p) => p !== input.professionalId);
          if (other) {
            sameTimeOtherPro = {
              start: s.start,
              professional_id: other,
              kind: 'same_time_other_professional',
            };
          }
        }
      }
    }

    sameProCandidates.sort((a, b) => a.dist - b.dist || a.start.localeCompare(b.start));
    const alternatives: SlotAlternativeDto[] = sameProCandidates.slice(0, 3).map((c) => ({
      start: c.start,
      professional_id: input.professionalId,
      kind: 'nearest_same_professional',
    }));
    if (sameTimeOtherPro) {
      alternatives.push(sameTimeOtherPro);
    }
    return alternatives;
  } catch {
    return [];
  }
}

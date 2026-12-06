import {
  addDaysIso,
  computeFreeStarts,
  localDayRangeUtc,
  subtractEpochs,
  type ComboPlanStepInput,
  type EpochInterval,
} from '@koovela/domain-time-grid';
import { AppError } from '@koovela/platform-errors';
import type { Kysely } from 'kysely';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { computeAvailability, resolveBranchContext, type AvailabilityResponseView, type AvailabilityStartView } from './free-slots.ts';
import { loadActiveOccupancyWindows } from './free-time.ts';
import { getSchedulingSettings } from './settings.ts';

/**
 * Disponibilidade para equipe (T039; REQ-AGD-040/041):
 * - sem antecedência mínima (`min_lead_min` ignorado);
 * - inclui serviços com visibilidade interna;
 * - filial pausada ou negócio despublicado ainda retornam horários, sinalizados por `business_paused`;
 * - com `include_outside_hours=true`, também inclui inícios de grade fora do expediente normal que não
 *   colidem com ocupação ou folga aprovada (`outside_hours: true`).
 */
export async function computeStaffAvailability(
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
    readonly professionalId?: string | undefined;
    readonly subjectId?: string | undefined;
    readonly fromDateIso: string;
    readonly days: number;
    readonly includeOutsideHours: boolean;
  },
): Promise<AvailabilityResponseView> {
  const base = await computeAvailability(deps, {
    ...input,
    mode: 'staff',
  });

  if (!input.includeOutsideHours) {
    return base;
  }

  const branchCtx = await resolveBranchContext(deps.ports, input.tenantId, input.branchId);
  if (!branchCtx) throw new AppError('platform.not_found', 404);
  const timezone = branchCtx.branch.timezone || 'America/Sao_Paulo';
  const settings = await getSchedulingSettings(deps.tenant, branchCtx.business.business_id);

  const eligible = await deps.ports.workforce.listEligibleProfessionals({
    tenantId: input.tenantId,
    branchId: input.branchId,
    itemKind: input.itemKind,
    itemId: input.itemId,
  });
  const candidates = input.professionalId ? eligible.filter((p) => p.professional_id === input.professionalId) : eligible;
  if (candidates.length === 0) return base;

  const refAt = localDayRangeUtc(input.fromDateIso, timezone).start;
  const serviceVer =
    input.itemKind === 'service'
      ? await deps.ports.catalog.getServiceVersionAt({ tenantId: input.tenantId, serviceId: input.itemId, branchId: input.branchId, at: refAt })
      : null;
  const comboPlan =
    input.itemKind === 'combo'
      ? await deps.ports.catalog.getComboPlan({ tenantId: input.tenantId, comboId: input.itemId, branchId: input.branchId, at: refAt })
      : null;

  const firstDay = localDayRangeUtc(input.fromDateIso, timezone);
  const lastDay = localDayRangeUtc(addDaysIso(input.fromDateIso, input.days - 1), timezone);
  const occupancies = await loadActiveOccupancyWindows(
    deps.tenant,
    candidates.map((c) => c.professional_id),
    firstDay.start,
    lastDay.end,
  );

  // Checa folgas aprovadas/diretas por profissional em todo o período para não oferecer encaixe sobre folga (REQ-AGD-043)
  const timeOffByPro = new Map<string, EpochInterval[]>();
  await Promise.all(
    candidates.map(async (c) => {
      const to = await deps.ports.workforce.checkTimeOff({
        tenantId: input.tenantId,
        professionalId: c.professional_id,
        from: firstDay.start,
        to: lastDay.end,
      });
      timeOffByPro.set(
        c.professional_id,
        to.items.map((x) => ({ startMs: new Date(x.starts_at).getTime(), endMs: new Date(x.ends_at).getTime() })),
      );
    }),
  );

  const enrichedDays = await Promise.all(
    base.days.map(async (day) => {
      const dayRange = localDayRangeUtc(day.date, timezone);
      const daySpan: EpochInterval = { startMs: dayRange.start.getTime(), endMs: dayRange.end.getTime() };
      const normalMap = new Map<string, Set<string>>();
      for (const s of day.starts) {
        normalMap.set(s.start, new Set(s.professional_ids));
      }

      const startProOutside = new Map<string, Set<string>>();
      for (const pro of candidates) {
        const blocked = [
          ...occupancies.filter((o) => o.professionalId === pro.professional_id).map((o) => ({ startMs: o.startMs, endMs: o.endMs })),
          ...(timeOffByPro.get(pro.professional_id) ?? []),
        ];
        const openDay = subtractEpochs([daySpan], blocked);
        if (openDay.length === 0) continue;

        let itemInput:
          | { readonly kind: 'service'; readonly durationMin: number; readonly prepMin: number; readonly cleanupMin: number }
          | { readonly kind: 'combo'; readonly steps: readonly ComboPlanStepInput[]; readonly gapMin: number };

        if (serviceVer) {
          const dur = input.subjectId
            ? (
                await deps.ports.subjectDuration.resolveDuration({
                  tenantId: input.tenantId,
                  itemId: input.itemId,
                  subjectId: input.subjectId,
                  baseDurationMin: pro.duration_min ?? serviceVer.duration_min,
                })
              ).durationMin
            : pro.duration_min ?? serviceVer.duration_min;
          itemInput = { kind: 'service', durationMin: dur, prepMin: serviceVer.prep_min, cleanupMin: serviceVer.cleanup_min };
        } else {
          itemInput = {
            kind: 'combo',
            steps: comboPlan!.steps.map((s) => ({ durationMin: s.duration_min, prepMin: s.prep_min, cleanupMin: s.cleanup_min })),
            gapMin: comboPlan!.gap_min,
          };
        }

        const allPossibleStarts = computeFreeStarts({
          dateIso: day.date,
          timeZone: timezone,
          gridMin: settings.slot_grid_min,
          freeIntervals: openDay,
          anchorIntervals: [daySpan],
          item: itemInput,
        });

        for (const st of allPossibleStarts) {
          const iso = st.toISOString();
          if (normalMap.get(iso)?.has(pro.professional_id)) continue;
          if (!startProOutside.has(iso)) startProOutside.set(iso, new Set());
          startProOutside.get(iso)!.add(pro.professional_id);
        }
      }

      const mergedStarts: AvailabilityStartView[] = [];
      for (const s of day.starts) {
        mergedStarts.push(s);
      }
      for (const [iso, outsidePros] of startProOutside.entries()) {
        if (!normalMap.has(iso)) {
          mergedStarts.push({ start: iso, professional_ids: [...outsidePros].sort(), outside_hours: true });
        }
      }
      mergedStarts.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
      return { date: day.date, starts: mergedStarts };
    }),
  );

  return {
    ...base,
    days: enrichedDays,
  };
}

import {
  addDaysIso,
  computeFreeStarts,
  intersectEpochs,
  localDateIsoOf,
  localDayRangeUtc,
  type ComboPlanStepInput,
} from '@koovela/domain-time-grid';
import { AppError } from '@koovela/platform-errors';
import type { Kysely } from 'kysely';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { enqueueSchedulingEvent } from '../events.ts';
import { availabilityDurationMs } from '../metrics.ts';
import { getWorkAndFreeIntervalsForRange } from './free-time.ts';
import { getSchedulingSettings } from './settings.ts';

export interface AvailabilityStartView {
  readonly start: string;
  readonly professional_ids: readonly string[];
  readonly outside_hours?: boolean | undefined;
}

export interface AvailabilityDayView {
  readonly date: string;
  readonly starts: readonly AvailabilityStartView[];
}

export interface AvailabilityResponseView {
  readonly timezone: string;
  readonly grid_min: number;
  readonly duration_rule_version_id?: string | null | undefined;
  readonly business_paused?: boolean | undefined;
  readonly days: readonly AvailabilityDayView[];
  readonly next_available_date: string | null;
}

export interface ComputeAvailabilityQuery {
  readonly tenantId: string;
  readonly branchId: string;
  readonly itemKind: 'service' | 'combo';
  readonly itemId: string;
  readonly professionalId?: string | undefined;
  readonly subjectId?: string | undefined;
  readonly slug?: string | undefined;
  readonly fromDateIso: string;
  readonly days: number;
  readonly mode: 'consumer' | 'staff';
  readonly includeOutsideHours?: boolean | undefined;
}

export async function resolveBranchContext(ports: SchedulingPorts, tenantId: string, branchId: string) {
  const summaries = await ports.tenancy.getBusinessesSummary({ tenantId });
  for (const biz of summaries) {
    const br = biz.branches.find((b) => b.branch_id === branchId);
    if (br) return { business: biz, branch: br };
  }
  return null;
}

/**
 * Calcula inícios livres para consumidor (US1; REQ-AGD-001..009) e base para equipe (US5).
 * Inclui duração customizada por profissional, preparo/limpeza, combos, próximo dia livre e
 * detecção de serviço impossível (`scheduling.service_never_fits.v1`).
 */
export async function computeAvailability(
  deps: {
    readonly tenant: Kysely<SchedulingTenantDb>;
    readonly ports: SchedulingPorts;
    readonly cache?: FreeTimeCache | undefined;
    readonly now?: (() => Date) | undefined;
  },
  q: ComputeAvailabilityQuery,
): Promise<AvailabilityResponseView> {
  const startedAt = performance.now();
  try {
    const now = deps.now?.() ?? new Date();
    const tenantState = await deps.ports.tenancy.getTenantState({ tenantId: q.tenantId });
    const branchCtx = await resolveBranchContext(deps.ports, q.tenantId, q.branchId);
    if (!branchCtx) throw new AppError('platform.not_found', 404);

    const timezone = branchCtx.branch.timezone || 'America/Sao_Paulo';
    const settings = await getSchedulingSettings(deps.tenant, branchCtx.business.business_id);

    const tenantActive = tenantState === null || tenantState === 'active';
    const businessBookable = !branchCtx.business.state || branchCtx.business.state === 'published';
    const branchBookable = !branchCtx.branch.state || branchCtx.branch.state === 'active';

    // REQ-AGD-009: tenant não ativo ou negócio/filial fora do ar devolvem lista vazia para consumidor
    if (!tenantActive || (q.mode === 'consumer' && (!businessBookable || !branchBookable))) {
      return {
        timezone,
        grid_min: settings.slot_grid_min,
        duration_rule_version_id: null,
        days: buildEmptyDays(q.fromDateIso, q.days),
        next_available_date: null,
      };
    }

    // REQ-AGD-040: serviços internos não aparecem para consumidor público
    if (q.mode === 'consumer' && q.slug) {
      const isPublic = await deps.ports.catalog.isItemPubliclyVisible({
        tenantId: q.tenantId,
        slug: q.slug,
        itemKind: q.itemKind,
        itemId: q.itemId,
      });
      if (!isPublic) {
        return {
          timezone,
          grid_min: settings.slot_grid_min,
          duration_rule_version_id: null,
          days: buildEmptyDays(q.fromDateIso, q.days),
          next_available_date: null,
        };
      }
    }

    const todayLocal = localDateIsoOf(now, timezone);
    const dayStart = localDayRangeUtc(q.fromDateIso, timezone).start;
    // Serviço/combo criado hoje tem valid_from = agora (ex.: 14h); usar 00h devolveria 404 para hoje.
    const refAt = q.fromDateIso === todayLocal && now.getTime() > dayStart.getTime() ? now : dayStart;
    const serviceVer =
      q.itemKind === 'service'
        ? await deps.ports.catalog.getServiceVersionAt({ tenantId: q.tenantId, serviceId: q.itemId, branchId: q.branchId, at: refAt })
        : null;
    const comboPlan =
      q.itemKind === 'combo'
        ? await deps.ports.catalog.getComboPlan({ tenantId: q.tenantId, comboId: q.itemId, branchId: q.branchId, at: refAt })
        : null;

    if (q.itemKind === 'service' && !serviceVer) throw new AppError('platform.not_found', 404);
    if (q.itemKind === 'combo' && !comboPlan) throw new AppError('platform.not_found', 404);
    if (q.mode === 'consumer' && (serviceVer?.visibility === 'internal' || comboPlan?.visibility === 'internal')) {
      return {
        timezone,
        grid_min: settings.slot_grid_min,
        duration_rule_version_id: null,
        days: buildEmptyDays(q.fromDateIso, q.days),
        next_available_date: null,
      };
    }

    const allEligible = await deps.ports.workforce.listEligibleProfessionals({
      tenantId: q.tenantId,
      branchId: q.branchId,
      itemKind: q.itemKind,
      itemId: q.itemId,
    });

    // REQ-AGD-005: quando consumidor não pode escolher profissional, consulta sempre devolve a união ("qualquer profissional")
    const effectiveProFilter =
      q.mode === 'consumer' && !settings.consumer_picks_professional ? undefined : q.professionalId;

    const candidates = effectiveProFilter
      ? allEligible.filter((p) => p.professional_id === effectiveProFilter)
      : allEligible;

    if (candidates.length === 0) {
      return {
        timezone,
        grid_min: settings.slot_grid_min,
        duration_rule_version_id: null,
        ...(q.mode === 'staff' && (!businessBookable || !branchBookable) ? { business_paused: true } : {}),
        days: buildEmptyDays(q.fromDateIso, q.days),
        next_available_date: null,
      };
    }

    const horizonLastDate = addDaysIso(todayLocal, settings.horizon_days - 1);
    const horizonEndMs = localDayRangeUtc(addDaysIso(todayLocal, settings.horizon_days), timezone).start.getTime();
    const minStartMs = q.mode === 'consumer' ? now.getTime() + settings.min_lead_min * 60_000 : 0;
    const maxStartMs = q.mode === 'consumer' ? horizonEndMs : undefined;

    let durationRuleVersionId: string | null = null;
    const subjectCache = new Map<number, { durationMin: number; versionId: string | null }>();
    const resolveSubject = async (baseMin: number) => {
      if (!q.subjectId) return { durationMin: baseMin, versionId: null };
      const cached = subjectCache.get(baseMin);
      if (cached) return cached;
      const res = await deps.ports.subjectDuration.resolveDuration({
        tenantId: q.tenantId,
        itemId: q.itemId,
        subjectId: q.subjectId,
        baseDurationMin: baseMin,
      });
      const out = { durationMin: res.durationMin, versionId: res.durationRuleVersionId };
      subjectCache.set(baseMin, out);
      if (res.durationRuleVersionId) durationRuleVersionId = res.durationRuleVersionId;
      return out;
    };

    const freeMap = await getWorkAndFreeIntervalsForRange({
      tenant: deps.tenant,
      tenantId: q.tenantId,
      branchId: q.branchId,
      timezone,
      professionalIds: candidates.map((c) => c.professional_id),
      fromDateIso: q.fromDateIso,
      days: q.days,
      workforce: deps.ports.workforce,
      cache: deps.cache,
    });

    const daysOut: AvailabilityDayView[] = [];
    let totalStartsFound = 0;

    for (let d = 0; d < q.days; d += 1) {
      const dateIso = addDaysIso(q.fromDateIso, d);
      if (q.mode === 'consumer' && dateIso > horizonLastDate) {
        daysOut.push({ date: dateIso, starts: [] });
        continue;
      }
      const dayRange = localDayRangeUtc(dateIso, timezone);
      const daySpan = [{ startMs: dayRange.start.getTime(), endMs: dayRange.end.getTime() }];
      const startMap = new Map<number, Set<string>>();

      for (const pro of candidates) {
        const entry = freeMap.get(pro.professional_id);
        if (!entry) continue;
        const dayWork = intersectEpochs(entry.workEpochs, daySpan);
        const dayFree = intersectEpochs(entry.freeEpochs, daySpan);
        if (dayFree.length === 0) continue;

        let itemInput:
          | { readonly kind: 'service'; readonly durationMin: number; readonly prepMin: number; readonly cleanupMin: number }
          | { readonly kind: 'combo'; readonly steps: readonly ComboPlanStepInput[]; readonly gapMin: number };

        if (serviceVer) {
          const baseDur = pro.duration_min ?? serviceVer.duration_min;
          const subj = await resolveSubject(baseDur);
          itemInput = {
            kind: 'service',
            durationMin: subj.durationMin,
            prepMin: serviceVer.prep_min,
            cleanupMin: serviceVer.cleanup_min,
          };
        } else {
          itemInput = {
            kind: 'combo',
            steps: comboPlan!.steps.map((s) => ({
              durationMin: s.duration_min,
              prepMin: s.prep_min,
              cleanupMin: s.cleanup_min,
            })),
            gapMin: comboPlan!.gap_min,
          };
        }

        const starts = computeFreeStarts({
          dateIso,
          timeZone: timezone,
          gridMin: settings.slot_grid_min,
          freeIntervals: dayFree,
          anchorIntervals: dayWork,
          item: itemInput,
          minStartMs,
          maxStartMs,
        });

        for (const st of starts) {
          const ms = st.getTime();
          if (!startMap.has(ms)) startMap.set(ms, new Set());
          startMap.get(ms)!.add(pro.professional_id);
        }
      }

      const orderedStarts: AvailabilityStartView[] = [...startMap.entries()]
        .sort(([a], [b]) => a - b)
        .map(([ms, pros]) => ({
          start: new Date(ms).toISOString(),
          professional_ids: [...pros].sort(),
        }));
      totalStartsFound += orderedStarts.length;
      daysOut.push({ date: dateIso, starts: orderedStarts });
    }

    // Edge case REQ-AGD-008: sem nenhum início na janela, procura o próximo dia livre dentro do horizonte
    let nextAvailableDate: string | null = null;
    if (totalStartsFound === 0) {
      const scanStart = addDaysIso(q.fromDateIso, q.days);
      const maxHorizonDate = q.mode === 'consumer' ? horizonLastDate : addDaysIso(scanStart, 30);
      if (scanStart <= maxHorizonDate) {
        let cursor = scanStart;
        const CHUNK = 14;
        while (cursor <= maxHorizonDate) {
          const remainingDays = Math.min(CHUNK, daysDiffIso(cursor, maxHorizonDate) + 1);
          const chunkMap = await getWorkAndFreeIntervalsForRange({
            tenant: deps.tenant,
            tenantId: q.tenantId,
            branchId: q.branchId,
            timezone,
            professionalIds: candidates.map((c) => c.professional_id),
            fromDateIso: cursor,
            days: remainingDays,
            workforce: deps.ports.workforce,
            cache: deps.cache,
          });
          for (let i = 0; i < remainingDays; i += 1) {
            const dIso = addDaysIso(cursor, i);
            const dr = localDayRangeUtc(dIso, timezone);
            const dSpan = [{ startMs: dr.start.getTime(), endMs: dr.end.getTime() }];
            for (const pro of candidates) {
              const entry = chunkMap.get(pro.professional_id);
              if (!entry) continue;
              const dFree = intersectEpochs(entry.freeEpochs, dSpan);
              if (dFree.length === 0) continue;
              const dWork = intersectEpochs(entry.workEpochs, dSpan);
              const itemInput = serviceVer
                ? {
                    kind: 'service' as const,
                    durationMin: (await resolveSubject(pro.duration_min ?? serviceVer.duration_min)).durationMin,
                    prepMin: serviceVer.prep_min,
                    cleanupMin: serviceVer.cleanup_min,
                  }
                : {
                    kind: 'combo' as const,
                    steps: comboPlan!.steps.map((s) => ({ durationMin: s.duration_min, prepMin: s.prep_min, cleanupMin: s.cleanup_min })),
                    gapMin: comboPlan!.gap_min,
                  };
              const found = computeFreeStarts({
                dateIso: dIso,
                timeZone: timezone,
                gridMin: settings.slot_grid_min,
                freeIntervals: dFree,
                anchorIntervals: dWork,
                item: itemInput,
                minStartMs,
                maxStartMs,
              });
              if (found.length > 0) {
                nextAvailableDate = dIso;
                break;
              }
            }
            if (nextAvailableDate) break;
          }
          if (nextAvailableDate) break;
          cursor = addDaysIso(cursor, CHUNK);
        }
      }

      // Edge case T016: serviço/combo maior que qualquer intervalo de trabalho da semana → aviso ao Proprietário
      const maxWorkSpan = [...freeMap.values()].reduce(
        (max, v) => v.workEpochs.reduce((m, e) => Math.max(m, e.endMs - e.startMs), max),
        0,
      );
      const minRequiredMs = serviceVer
        ? (Math.min(...candidates.map((c) => c.duration_min ?? serviceVer.duration_min)) + serviceVer.prep_min + serviceVer.cleanup_min) * 60_000
        : (comboPlan!.steps.reduce((acc, s, idx) => acc + s.duration_min + (idx === 0 ? s.prep_min : 0) + (idx === comboPlan!.steps.length - 1 ? s.cleanup_min : 0) + (idx > 0 ? comboPlan!.gap_min : 0), 0)) * 60_000;

      if (maxWorkSpan > 0 && minRequiredMs > maxWorkSpan) {
        await enqueueSchedulingEvent(
          deps.tenant,
          'scheduling.service_never_fits.v1',
          {
            branch_id: q.branchId,
            item_kind: q.itemKind,
            item_id: q.itemId,
            total_min: Math.round(minRequiredMs / 60_000),
          },
          { tenantId: q.tenantId, actorType: 'system', actorId: 'availability-engine', correlationId: '00000000-0000-7000-8000-000000000000' },
        ).catch(() => undefined);
      }
    }

    return {
      timezone,
      grid_min: settings.slot_grid_min,
      duration_rule_version_id: durationRuleVersionId,
      ...(q.mode === 'staff' && (!businessBookable || !branchBookable) ? { business_paused: true } : {}),
      days: daysOut,
      next_available_date: nextAvailableDate,
    };
  } finally {
    availabilityDurationMs.record(performance.now() - startedAt, { mode: q.mode });
  }
}

function buildEmptyDays(fromDateIso: string, days: number): AvailabilityDayView[] {
  const out: AvailabilityDayView[] = [];
  for (let i = 0; i < days; i += 1) {
    out.push({ date: addDaysIso(fromDateIso, i), starts: [] });
  }
  return out;
}

function daysDiffIso(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  return Math.max(0, Math.floor((b - a) / 86_400_000));
}

import {
  addDaysIso,
  intersectEpochs,
  localDayRangeUtc,
  mergeEpochs,
  subtractEpochs,
  type EpochInterval,
} from '@koovela/domain-time-grid';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { WorkforcePort } from '../clients/workforce.ts';
import type { SchedulingTenantDb } from '../db.ts';

export interface ActiveOccupancyWindow {
  readonly occupancyId: string;
  readonly professionalId: string;
  readonly resourceId: string | null;
  readonly startMs: number;
  readonly endMs: number;
}

/**
 * Busca todas as ocupações ativas (`released_at IS NULL` e holds não expirados) de um conjunto de
 * profissionais que interceptam `[fromUtc, toUtc)`. Sempre lê a fonte da verdade (MySQL).
 */
export async function loadActiveOccupancyWindows(
  tenant: Kysely<SchedulingTenantDb>,
  professionalIds: readonly string[],
  fromUtc: Date,
  toUtc: Date,
  resourceId?: string | null | undefined,
  now: Date = new Date(),
): Promise<ActiveOccupancyWindow[]> {
  if (professionalIds.length === 0 && !resourceId) return [];
  const proBins = professionalIds.map(uuidToBin);

  let q = tenant
    .selectFrom('scheduling_occupancy')
    .select(['occupancy_id', 'professional_id', 'resource_id', 'protected_start', 'protected_end', 'kind', 'expires_at'])
    .where('released_at', 'is', null)
    .where('protected_end', '>', fromUtc)
    .where('protected_start', '<', toUtc);

  if (proBins.length > 0 && resourceId) {
    const resBin = uuidToBin(resourceId);
    q = q.where((eb) => eb.or([eb('professional_id', 'in', proBins), eb('resource_id', '=', resBin)]));
  } else if (proBins.length > 0) {
    q = q.where('professional_id', 'in', proBins);
  } else if (resourceId) {
    q = q.where('resource_id', '=', uuidToBin(resourceId));
  }

  const rows = await q.execute();
  const nowMs = now.getTime();
  const active: ActiveOccupancyWindow[] = [];
  for (const r of rows) {
    // Hold já expirado além do prazo (mesmo antes do reaper rodar) não bloqueia consulta futura?
    // Princípio I & REQ-AGD-032: hold permanece bloqueando até ser liberado pelo reaper ou confirmação,
    // evitando que consulta prometa um horário antes de as células serem removidas!
    void nowMs;
    active.push({
      occupancyId: binToUuid(r.occupancy_id),
      professionalId: binToUuid(r.professional_id),
      resourceId: r.resource_id ? binToUuid(r.resource_id) : null,
      startMs: new Date(r.protected_start).getTime(),
      endMs: new Date(r.protected_end).getTime(),
    });
  }
  return active;
}

export interface ProfessionalDayFreeTime {
  readonly professionalId: string;
  readonly workEpochs: readonly EpochInterval[];
  readonly freeEpochs: readonly EpochInterval[];
}

/**
 * Calcula tempo de trabalho e tempo livre (`escala ∩ filial − folgas − ocupações`) por profissional
 * em uma janela `[fromUtc, toUtc)`, usando o cache de trabalho em Redis com fallback transparente
 * e subtração sempre viva das ocupações no MySQL (T015 / REQ-AGD-052).
 */
export async function getWorkAndFreeIntervalsForRange(deps: {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly tenantId: string;
  readonly branchId: string;
  readonly timezone: string;
  readonly professionalIds: readonly string[];
  readonly fromDateIso: string;
  readonly days: number;
  readonly workforce: WorkforcePort;
  readonly cache?: FreeTimeCache | undefined;
  readonly resourceId?: string | null | undefined;
}): Promise<Map<string, { readonly workEpochs: readonly EpochInterval[]; readonly freeEpochs: readonly EpochInterval[] }>> {
  const result = new Map<string, { readonly workEpochs: readonly EpochInterval[]; readonly freeEpochs: readonly EpochInterval[] }>();
  if (deps.professionalIds.length === 0 || deps.days <= 0) return result;

  const firstDay = localDayRangeUtc(deps.fromDateIso, deps.timezone);
  const lastDateIso = addDaysIso(deps.fromDateIso, deps.days - 1);
  const lastDay = localDayRangeUtc(lastDateIso, deps.timezone);
  const rangeFrom = firstDay.start;
  const rangeTo = lastDay.end;

  const dayDates: string[] = [];
  for (let i = 0; i < deps.days; i += 1) {
    dayDates.push(addDaysIso(deps.fromDateIso, i));
  }

  // Lê ocupações vivas do MySQL em lote para todos os profissionais da consulta
  const occupancies = await loadActiveOccupancyWindows(deps.tenant, deps.professionalIds, rangeFrom, rangeTo, deps.resourceId);

  await Promise.all(
    deps.professionalIds.map(async (proId) => {
      const cachedDays = new Map<string, EpochInterval[]>();
      const missingDates: string[] = [];

      for (const dateIso of dayDates) {
        const hit = deps.cache ? await deps.cache.get(deps.tenantId, deps.branchId, proId, dateIso) : null;
        if (hit) {
          cachedDays.set(dateIso, [...hit.intervals]);
        } else {
          missingDates.push(dateIso);
        }
      }

      if (missingDates.length > 0) {
        const fetchFrom = localDayRangeUtc(missingDates[0]!, deps.timezone).start;
        const fetchTo = localDayRangeUtc(missingDates[missingDates.length - 1]!, deps.timezone).end;
        const wi = await deps.workforce.getWorkIntervals({
          tenantId: deps.tenantId,
          professionalId: proId,
          branchId: deps.branchId,
          from: fetchFrom,
          to: fetchTo,
        });
        const allWork: EpochInterval[] = (wi?.intervals ?? []).map((x) => ({
          startMs: new Date(x.start).getTime(),
          endMs: new Date(x.end).getTime(),
        }));
        const version = wi?.version ?? '0';
        const nowTs = Date.now();

        for (const dIso of missingDates) {
          const dr = localDayRangeUtc(dIso, deps.timezone);
          const slice = intersectEpochs(allWork, [{ startMs: dr.start.getTime(), endMs: dr.end.getTime() }]);
          cachedDays.set(dIso, slice);
          if (deps.cache) {
            await deps.cache.set(deps.tenantId, deps.branchId, proId, dIso, {
              version,
              intervals: slice,
              updatedAt: nowTs,
            });
          }
        }
      }

      const workEpochs = mergeEpochs(dayDates.flatMap((d) => cachedDays.get(d) ?? []));
      const proOccs: EpochInterval[] = occupancies
        .filter((o) => o.professionalId === proId || (deps.resourceId && o.resourceId === deps.resourceId))
        .map((o) => ({ startMs: o.startMs, endMs: o.endMs }));
      const freeEpochs = subtractEpochs(workEpochs, proOccs);
      result.set(proId, { workEpochs, freeEpochs });
    }),
  );

  return result;
}

/**
 * Ordena candidatos pelo menor tempo ocupado no dia da reserva (`least_busy_day`, T014/REQ-AGD-004);
 * empate é decidido deterministicamente por `professional_id` ascendente.
 */
export async function rankProfessionalsLeastBusyOnDate(
  tenant: Kysely<SchedulingTenantDb>,
  candidateIds: readonly string[],
  dateIso: string,
  timezone: string,
): Promise<string[]> {
  if (candidateIds.length <= 1) return [...candidateIds];
  const { start, end } = localDayRangeUtc(dateIso, timezone);
  const startMs = start.getTime();
  const endMs = end.getTime();
  const occs = await loadActiveOccupancyWindows(tenant, candidateIds, start, end);

  const countByPro = new Map<string, number>();
  const minsByPro = new Map<string, number>();
  for (const id of candidateIds) {
    countByPro.set(id, 0);
    minsByPro.set(id, 0);
  }
  for (const o of occs) {
    const overlap = Math.max(0, Math.min(endMs, o.endMs) - Math.max(startMs, o.startMs));
    countByPro.set(o.professionalId, (countByPro.get(o.professionalId) ?? 0) + 1);
    minsByPro.set(o.professionalId, (minsByPro.get(o.professionalId) ?? 0) + overlap);
  }

  return [...candidateIds].sort((a, b) => {
    const cDiff = (countByPro.get(a) ?? 0) - (countByPro.get(b) ?? 0);
    if (cDiff !== 0) return cDiff;
    const mDiff = (minsByPro.get(a) ?? 0) - (minsByPro.get(b) ?? 0);
    if (mDiff !== 0) return mDiff;
    return a.localeCompare(b);
  });
}

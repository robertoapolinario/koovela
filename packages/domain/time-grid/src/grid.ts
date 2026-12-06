import { computeComboWindowsMs, MINUTE_MS, outwardProtectedWindowMs, type ComboPlanStepInput } from './cells.ts';
import { containsEpoch, mergeEpochs, type EpochInterval } from './intervals.ts';

/**
 * Grade de horários livres em fuso IANA local (T008; REQ-AGD-002/006).
 * Usa `Intl.DateTimeFormat` nativo do Node 24 com tabela ICU completa.
 */
export const VALID_GRID_MINUTES = [5, 10, 15, 20, 30, 60] as const;
export type SlotGridMin = (typeof VALID_GRID_MINUTES)[number];

export interface LocalDateTimeParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = fmtCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    fmtCache.set(timeZone, fmt);
  }
  return fmt;
}

export function localPartsOf(utcDate: Date, timeZone: string): LocalDateTimeParts {
  const parts = getFormatter(timeZone).formatToParts(utcDate);
  const num = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: num('year'),
    month: num('month'),
    day: num('day'),
    hour: num('hour'),
    minute: num('minute'),
    second: num('second'),
  };
}

export function localDateIsoOf(utcDate: Date, timeZone: string): string {
  const p = localPartsOf(utcDate, timeZone);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function addDaysIso(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

export function weekdayIsoOf(dateIso: string): number {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dow = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return dow === 0 ? 7 : dow;
}

export function datesBetweenUtc(from: Date, to: Date, timeZone: string): string[] {
  if (to.getTime() <= from.getTime()) return [];
  const first = localDateIsoOf(from, timeZone);
  const last = localDateIsoOf(new Date(to.getTime() - 1), timeZone);
  const out: string[] = [];
  let cur = first;
  while (cur <= last) {
    out.push(cur);
    cur = addDaysIso(cur, 1);
  }
  return out;
}

function sameLocalMinute(utcMs: number, y: number, m: number, d: number, hh: number, mm: number, timeZone: string): boolean {
  const p = localPartsOf(new Date(utcMs), timeZone);
  return p.year === y && p.month === m && p.day === d && p.hour === hh && p.minute === mm;
}

/**
 * Resolve `(dateIso, hour, minute)` em `timeZone` para UTC:
 * - se a hora local não existir (pulo de início de horário de verão), devolve `null`;
 * - se a hora local se repetir (fim de horário de verão), devolve a 1ª ocorrência apenas.
 */
export function resolveLocalTimeUtc(
  dateIso: string,
  hour: number,
  minute: number,
  timeZone: string,
): Date | null {
  const [y, m, d] = dateIso.split('-').map(Number);
  if (!y || !m || !d) return null;
  const targetAsUtc = Date.UTC(y, m - 1, d, hour, minute, 0);
  let guess = targetAsUtc;
  for (let i = 0; i < 4; i += 1) {
    const p = localPartsOf(new Date(guess), timeZone);
    const renderedAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = targetAsUtc - renderedAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  if (!sameLocalMinute(guess, y, m, d, hour, minute, timeZone)) {
    return null;
  }
  // Em horário ambíguo (volta de relógio em DST), garante sempre o 1º instante.
  for (const offset of [60 * MINUTE_MS, 30 * MINUTE_MS]) {
    if (sameLocalMinute(guess - offset, y, m, d, hour, minute, timeZone)) {
      guess -= offset;
    }
  }
  return new Date(guess);
}

/** Janela UTC exata `[start, end)` de um dia calendário local no fuso informado. */
export function localDayRangeUtc(dateIso: string, timeZone: string): { readonly start: Date; readonly end: Date } {
  const start = resolveLocalTimeUtc(dateIso, 0, 0, timeZone) ?? resolveLocalTimeUtc(dateIso, 1, 0, timeZone)!;
  const nextDate = addDaysIso(dateIso, 1);
  const end = resolveLocalTimeUtc(nextDate, 0, 0, timeZone) ?? resolveLocalTimeUtc(nextDate, 1, 0, timeZone)!;
  return { start, end };
}

export interface GridCandidateInput {
  readonly dateIso: string;
  readonly timeZone: string;
  readonly gridMin: number;
  /** Intervalos de trabalho do profissional naquele dia/período (já descontadas folgas quando consumidor, ou raw para visão equipe). */
  readonly freeIntervals: readonly EpochInterval[];
  /** Intervalos de alinhamento de grade (início de cada bloco de expediente). */
  readonly anchorIntervals?: readonly EpochInterval[] | undefined;
}

/**
 * Gera os inícios candidatos (`UTC Date`) na data `dateIso`, alinhados ao início de cada bloco de
 * expediente na hora local da filial e passo `gridMin`, filtrando horas inexistentes e duplicadas
 * no horário de verão.
 */
export function generateAlignedLocalStarts(
  anchorIntervals: readonly EpochInterval[],
  dateIso: string,
  timeZone: string,
  gridMin: number,
): Date[] {
  const dayRange = localDayRangeUtc(dateIso, timeZone);
  const dayStartMs = dayRange.start.getTime();
  const dayEndMs = dayRange.end.getTime();
  const seen = new Set<number>();
  const out: Date[] = [];

  for (const anchor of mergeEpochs(anchorIntervals)) {
    const segStartMs = Math.max(anchor.startMs, dayStartMs);
    const segEndMs = Math.min(anchor.endMs, dayEndMs);
    if (segEndMs <= segStartMs) continue;

    const pStart = localPartsOf(new Date(segStartMs), timeZone);
    const pEnd = localPartsOf(new Date(segEndMs - 1), timeZone);
    const startWallMin = pStart.hour * 60 + pStart.minute;
    const endWallMin = pEnd.hour * 60 + pEnd.minute + (segEndMs === dayEndMs ? 1 : 0);

    for (let wallMin = startWallMin; wallMin <= endWallMin; wallMin += gridMin) {
      const hh = Math.floor(wallMin / 60);
      const mm = wallMin % 60;
      if (hh >= 24) break;
      const resolved = resolveLocalTimeUtc(dateIso, hh, mm, timeZone);
      if (!resolved) continue; // hora inexistente em DST (pulo adiante)
      const ms = resolved.getTime();
      if (ms < segStartMs || ms >= segEndMs) continue;
      if (seen.has(ms)) continue; // hora ambígua em DST (oferecida uma vez só)
      seen.add(ms);
      out.push(resolved);
    }
  }

  return out.sort((a, b) => a.getTime() - b.getTime());
}

export interface ComputeFreeStartsInput {
  readonly dateIso: string;
  readonly timeZone: string;
  readonly gridMin: number;
  readonly freeIntervals: readonly EpochInterval[];
  readonly anchorIntervals?: readonly EpochInterval[] | undefined;
  readonly item:
    | { readonly kind: 'service'; readonly durationMin: number; readonly prepMin: number; readonly cleanupMin: number }
    | { readonly kind: 'combo'; readonly steps: readonly ComboPlanStepInput[]; readonly gapMin: number };
  readonly minStartMs?: number | undefined;
  readonly maxStartMs?: number | undefined;
}

/**
 * Filtra os inícios alinhados à grade cujo atendimento inteiro (janela protegida com preparo,
 * etapas de combo e limpeza arredondados a 5 min) cabe nos intervalos livres do profissional.
 */
export function computeFreeStarts(input: ComputeFreeStartsInput): Date[] {
  const mergedFree = mergeEpochs(input.freeIntervals);
  if (mergedFree.length === 0) return [];
  const anchors = input.anchorIntervals && input.anchorIntervals.length > 0 ? input.anchorIntervals : mergedFree;
  const candidates = generateAlignedLocalStarts(anchors, input.dateIso, input.timeZone, input.gridMin);
  const out: Date[] = [];

  for (const cand of candidates) {
    const startMs = cand.getTime();
    if (input.minStartMs !== undefined && startMs < input.minStartMs) continue;
    if (input.maxStartMs !== undefined && startMs >= input.maxStartMs) continue;

    if (input.item.kind === 'service') {
      const prot = outwardProtectedWindowMs(
        startMs,
        startMs + input.item.durationMin * MINUTE_MS,
        input.item.prepMin,
        input.item.cleanupMin,
      );
      if (mergedFree.some((f) => containsEpoch(f, prot))) {
        out.push(cand);
      }
    } else {
      const combo = computeComboWindowsMs(startMs, input.item.steps, input.item.gapMin);
      const fitsAll = combo.steps.every((st) =>
        mergedFree.some((f) => containsEpoch(f, { startMs: st.protectedStartMs, endMs: st.protectedEndMs })),
      );
      if (fitsAll) {
        out.push(cand);
      }
    }
  }

  return out;
}

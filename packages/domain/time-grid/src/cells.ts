import type { EpochInterval } from './intervals.ts';

/**
 * Discretização de janelas protegidas em células de 5 minutos arredondadas para fora (T008;
 * research R2; data-model.md `scheduling_occupancy`).
 */
export const CELL_MINUTES = 5;
export const CELL_MS = CELL_MINUTES * 60_000;
export const MINUTE_MS = 60_000;

export function floor5MinMs(utcMs: number): number {
  return Math.floor(utcMs / CELL_MS) * CELL_MS;
}

export function ceil5MinMs(utcMs: number): number {
  return Math.ceil(utcMs / CELL_MS) * CELL_MS;
}

/** Janela protegida com preparo e limpeza arredondados para fora a múltiplos de 5 min. */
export function outwardProtectedWindowMs(
  shownStartMs: number,
  shownEndMs: number,
  prepMin = 0,
  cleanupMin = 0,
): EpochInterval {
  if (shownEndMs <= shownStartMs) {
    throw new Error('shownEndMs deve ser maior que shownStartMs');
  }
  if (prepMin < 0 || cleanupMin < 0) {
    throw new Error('prepMin e cleanupMin devem ser >= 0');
  }
  const rawStart = shownStartMs - prepMin * MINUTE_MS;
  const rawEnd = shownEndMs + cleanupMin * MINUTE_MS;
  return {
    startMs: floor5MinMs(rawStart),
    endMs: ceil5MinMs(rawEnd),
  };
}

/** Gera todos os inícios de célula `[cellStart, cellStart + 5m)` para uma janela protegida. */
export function cellsForProtectedMs(protectedStartMs: number, protectedEndMs: number): Date[] {
  const start = floor5MinMs(protectedStartMs);
  const end = ceil5MinMs(protectedEndMs);
  if (end <= start) return [];
  const count = (end - start) / CELL_MS;
  const cells: Date[] = [];
  for (let i = 0; i < count; i += 1) {
    cells.push(new Date(start + i * CELL_MS));
  }
  return cells;
}

export interface ComboPlanStepInput {
  readonly durationMin: number;
  readonly prepMin: number;
  readonly cleanupMin: number;
}

export interface ComputedStepWindow {
  readonly stepIndex: number;
  readonly shownStartMs: number;
  readonly shownEndMs: number;
  readonly protectedStartMs: number;
  readonly protectedEndMs: number;
  readonly cells: readonly Date[];
}

export interface ComputedComboWindows {
  readonly shownStartMs: number;
  readonly shownEndMs: number;
  readonly protectedStartMs: number;
  readonly protectedEndMs: number;
  readonly steps: readonly ComputedStepWindow[];
}

/**
 * Calcula as janelas de um combo passo a passo (T035 / REQ-AGD-024):
 * - preparo só antes da 1ª etapa (`steps[0].prepMin`);
 * - limpeza só depois da última etapa (`steps[last].cleanupMin`);
 * - intervalo `gapMin` entre etapas consecutivas.
 */
export function computeComboWindowsMs(
  slotStartMs: number,
  steps: readonly ComboPlanStepInput[],
  gapMin: number,
): ComputedComboWindows {
  if (steps.length === 0) throw new Error('combo precisa de ao menos 1 etapa');
  const computed: ComputedStepWindow[] = [];
  let cursor = slotStartMs;

  for (let idx = 0; idx < steps.length; idx += 1) {
    const s = steps[idx]!;
    const shownStartMs = cursor;
    const shownEndMs = shownStartMs + s.durationMin * MINUTE_MS;
    const prep = idx === 0 ? s.prepMin : 0;
    const cleanup = idx === steps.length - 1 ? s.cleanupMin : 0;
    const prot = outwardProtectedWindowMs(shownStartMs, shownEndMs, prep, cleanup);
    computed.push({
      stepIndex: idx + 1,
      shownStartMs,
      shownEndMs,
      protectedStartMs: prot.startMs,
      protectedEndMs: prot.endMs,
      cells: cellsForProtectedMs(prot.startMs, prot.endMs),
    });
    cursor = shownEndMs + gapMin * MINUTE_MS;
  }

  const first = computed[0]!;
  const last = computed[computed.length - 1]!;
  return {
    shownStartMs: first.shownStartMs,
    shownEndMs: last.shownEndMs,
    protectedStartMs: first.protectedStartMs,
    protectedEndMs: last.protectedEndMs,
    steps: computed,
  };
}

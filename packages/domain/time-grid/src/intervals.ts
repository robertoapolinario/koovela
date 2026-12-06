/**
 * Álgebra pura de intervalos semiabertos `[start, end)` em ms UTC (T008).
 * Todas as operações devolvem intervalos disjuntos, não vazios (`end > start`) e ordenados.
 */
export interface EpochInterval {
  readonly startMs: number;
  readonly endMs: number;
}

export interface UtcInterval {
  readonly start: Date;
  readonly end: Date;
}

export const toEpoch = (i: UtcInterval): EpochInterval => ({
  startMs: i.start.getTime(),
  endMs: i.end.getTime(),
});

export const fromEpoch = (i: EpochInterval): UtcInterval => ({
  start: new Date(i.startMs),
  end: new Date(i.endMs),
});

export function mergeEpochs(intervals: readonly EpochInterval[]): EpochInterval[] {
  const valid = intervals
    .filter((i) => Number.isFinite(i.startMs) && Number.isFinite(i.endMs) && i.endMs > i.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const out: EpochInterval[] = [];
  for (const cur of valid) {
    const prev = out[out.length - 1];
    if (!prev || cur.startMs > prev.endMs) {
      out.push({ startMs: cur.startMs, endMs: cur.endMs });
    } else if (cur.endMs > prev.endMs) {
      out[out.length - 1] = { startMs: prev.startMs, endMs: cur.endMs };
    }
  }
  return out;
}

export function intersectEpochs(a: readonly EpochInterval[], b: readonly EpochInterval[]): EpochInterval[] {
  const ma = mergeEpochs(a);
  const mb = mergeEpochs(b);
  const out: EpochInterval[] = [];
  let i = 0;
  let j = 0;
  while (i < ma.length && j < mb.length) {
    const ia = ma[i]!;
    const ib = mb[j]!;
    const startMs = Math.max(ia.startMs, ib.startMs);
    const endMs = Math.min(ia.endMs, ib.endMs);
    if (endMs > startMs) out.push({ startMs, endMs });
    if (ia.endMs < ib.endMs) i += 1;
    else j += 1;
  }
  return out;
}

export function subtractEpochs(base: readonly EpochInterval[], cut: readonly EpochInterval[]): EpochInterval[] {
  let current = mergeEpochs(base);
  const cuts = mergeEpochs(cut);
  if (current.length === 0 || cuts.length === 0) return current;

  for (const c of cuts) {
    const next: EpochInterval[] = [];
    for (const b of current) {
      if (c.endMs <= b.startMs || c.startMs >= b.endMs) {
        next.push(b);
      } else {
        if (c.startMs > b.startMs) next.push({ startMs: b.startMs, endMs: c.startMs });
        if (c.endMs < b.endMs) next.push({ startMs: c.endMs, endMs: b.endMs });
      }
    }
    current = next;
    if (current.length === 0) break;
  }
  return current;
}

export function overlapsEpoch(a: EpochInterval, b: EpochInterval): boolean {
  return a.startMs < b.endMs && b.startMs < a.endMs;
}

export function containsEpoch(outer: EpochInterval, inner: EpochInterval): boolean {
  return inner.endMs > inner.startMs && outer.startMs <= inner.startMs && inner.endMs <= outer.endMs;
}

export const mergeIntervals = (intervals: readonly UtcInterval[]): UtcInterval[] => mergeEpochs(intervals.map(toEpoch)).map(fromEpoch);

export const intersectIntervals = (a: readonly UtcInterval[], b: readonly UtcInterval[]): UtcInterval[] =>
  intersectEpochs(a.map(toEpoch), b.map(toEpoch)).map(fromEpoch);

export const subtractIntervals = (base: readonly UtcInterval[], cut: readonly UtcInterval[]): UtcInterval[] =>
  subtractEpochs(base.map(toEpoch), cut.map(toEpoch)).map(fromEpoch);

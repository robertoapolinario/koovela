/**
 * Conversão IANA local (`YYYY-MM-DD`, `HH:mm`) <-> instante UTC e álgebra de intervalos (T005).
 * Usa `Intl.DateTimeFormat` nativo do runtime Node 24 com tabela ICU completa.
 */
export interface UtcInterval {
  readonly start: Date;
  readonly end: Date;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(timeZone: string): Intl.DateTimeFormat {
  let f = fmtCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    fmtCache.set(timeZone, f);
  }
  return f;
}

function partsOf(date: Date, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = fmt(timeZone).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

/** Data calendário (`YYYY-MM-DD`) do instante no fuso IANA. */
export function localDateOf(at: Date, timeZone: string): string {
  const p = partsOf(at, timeZone);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Dia da semana ISO (1 = segunda .. 7 = domingo) de uma data calendário `YYYY-MM-DD`. */
export function weekdayIsoOf(dateIso: string): number {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dow = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return dow === 0 ? 7 : dow;
}

/** Avança `days` dias no calendário `YYYY-MM-DD`. */
export function addDaysIso(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const u = new Date(Date.UTC(y!, m! - 1, d! + days));
  return u.toISOString().slice(0, 10);
}

/** Lista datas calendário (`YYYY-MM-DD`) no fuso IANA que interceptam o intervalo UTC `[from, to)`. */
export function datesBetweenUtc(from: Date, to: Date, timeZone: string): string[] {
  if (to.getTime() <= from.getTime()) return [];
  const startParts = partsOf(from, timeZone);
  const endParts = partsOf(new Date(to.getTime() - 1), timeZone);
  const first = `${String(startParts.year).padStart(4, '0')}-${String(startParts.month).padStart(2, '0')}-${String(startParts.day).padStart(2, '0')}`;
  const last = `${String(endParts.year).padStart(4, '0')}-${String(endParts.month).padStart(2, '0')}-${String(endParts.day).padStart(2, '0')}`;
  const out: string[] = [];
  let cur = first;
  while (cur <= last) {
    out.push(cur);
    cur = addDaysIso(cur, 1);
  }
  return out;
}

/** Converte data local (`YYYY-MM-DD`) e hora local (`HH:mm` ou `HH:mm:ss`) em fuso IANA para `Date` UTC. */
export function localDateTimeToUtc(dateIso: string, timeLocal: string, timeZone: string): Date {
  const [y, m, d] = dateIso.split('-').map(Number);
  const [hh, mm, ss = 0] = timeLocal.split(':').map(Number);
  const targetAsUtc = Date.UTC(y!, m! - 1, d!, hh!, mm!, ss);
  let guess = targetAsUtc;
  for (let i = 0; i < 3; i++) {
    const p = partsOf(new Date(guess), timeZone);
    const renderedAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = targetAsUtc - renderedAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

export function mergeIntervals(intervals: readonly UtcInterval[]): UtcInterval[] {
  const valid = intervals
    .filter((i) => i.end.getTime() > i.start.getTime())
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  const out: UtcInterval[] = [];
  for (const cur of valid) {
    const prev = out[out.length - 1];
    if (!prev || cur.start.getTime() > prev.end.getTime()) {
      out.push({ start: cur.start, end: cur.end });
    } else if (cur.end.getTime() > prev.end.getTime()) {
      out[out.length - 1] = { start: prev.start, end: cur.end };
    }
  }
  return out;
}

export function intersectIntervals(a: readonly UtcInterval[], b: readonly UtcInterval[]): UtcInterval[] {
  const ma = mergeIntervals(a);
  const mb = mergeIntervals(b);
  const out: UtcInterval[] = [];
  let i = 0;
  let j = 0;
  while (i < ma.length && j < mb.length) {
    const ia = ma[i]!;
    const ib = mb[j]!;
    const start = Math.max(ia.start.getTime(), ib.start.getTime());
    const end = Math.min(ia.end.getTime(), ib.end.getTime());
    if (start < end) out.push({ start: new Date(start), end: new Date(end) });
    if (ia.end.getTime() < ib.end.getTime()) i++;
    else j++;
  }
  return out;
}

export function subtractIntervals(base: readonly UtcInterval[], cut: readonly UtcInterval[]): UtcInterval[] {
  const mBase = mergeIntervals(base);
  const mCut = mergeIntervals(cut);
  let current = mBase;
  for (const c of mCut) {
    const next: UtcInterval[] = [];
    for (const seg of current) {
      if (c.end.getTime() <= seg.start.getTime() || c.start.getTime() >= seg.end.getTime()) {
        next.push(seg);
        continue;
      }
      if (c.start.getTime() > seg.start.getTime()) {
        next.push({ start: seg.start, end: c.start });
      }
      if (c.end.getTime() < seg.end.getTime()) {
        next.push({ start: c.end, end: seg.end });
      }
    }
    current = next;
  }
  return mergeIntervals(current);
}

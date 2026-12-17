import { addDaysIso, resolveLocalTimeUtc, weekdayIsoOf } from '@koovela/domain-time-grid';

/**
 * Expansão pura da regra de uma série recorrente (spec 013, research R2; T006).
 *
 * A regra vale em hora local da filial: cada ocorrência tem uma data local e um horário local fixo,
 * convertidos para UTC por data com a base IANA (horário de verão histórico incluído).
 * A sequência 1 é a data âncora (a do agendamento que virou série).
 */
export type Frequency = 'weekly' | 'every_2_weeks' | 'every_3_weeks' | 'every_4_weeks' | 'monthly_by_weekday_position';
export type MonthPosition = 1 | 2 | 3 | 4 | 'last';
export type SeriesEnds =
  | { readonly kind: 'after_n'; readonly count: number }
  | { readonly kind: 'on_date'; readonly date: string }
  | { readonly kind: 'never' };

export interface RecurrenceRule {
  /** Data local (YYYY-MM-DD) da 1ª ocorrência. */
  readonly anchorDate: string;
  /** Horário local `HH:MM`. */
  readonly localTime: string;
  readonly frequency: Frequency;
  /** Obrigatória em `monthly_by_weekday_position`. */
  readonly monthPosition?: MonthPosition | null;
  readonly ends: SeriesEnds;
  readonly timeZone: string;
}

export interface Occurrence {
  readonly sequence: number;
  readonly localDate: string;
  readonly startUtc: Date;
}

export const MIN_AFTER_N = 2;
export const MAX_AFTER_N = 52;

export class InvalidRecurrenceRule extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidRecurrenceRule';
  }
}

const WEEKS: Record<Exclude<Frequency, 'monthly_by_weekday_position'>, number> = {
  weekly: 1,
  every_2_weeks: 2,
  every_3_weeks: 3,
  every_4_weeks: 4,
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

function parseLocalTime(localTime: string): { hour: number; minute: number } {
  const m = LOCAL_TIME.exec(localTime);
  if (!m) throw new InvalidRecurrenceRule(`localTime inválido: ${localTime}`);
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

export function validateRule(rule: RecurrenceRule): void {
  if (!ISO_DATE.test(rule.anchorDate) || addDaysIso(rule.anchorDate, 0) !== rule.anchorDate) {
    throw new InvalidRecurrenceRule(`anchorDate inválida: ${rule.anchorDate}`);
  }
  parseLocalTime(rule.localTime);
  if (rule.frequency === 'monthly_by_weekday_position') {
    const p = rule.monthPosition;
    if (p !== 'last' && p !== 1 && p !== 2 && p !== 3 && p !== 4) {
      throw new InvalidRecurrenceRule('monthPosition obrigatória (1–4 ou last) na frequência mensal');
    }
  }
  if (rule.ends.kind === 'after_n') {
    const n = rule.ends.count;
    if (!Number.isInteger(n) || n < MIN_AFTER_N || n > MAX_AFTER_N) {
      throw new InvalidRecurrenceRule(`after_n fora de ${MIN_AFTER_N}–${MAX_AFTER_N}: ${n}`);
    }
  }
  if (rule.ends.kind === 'on_date') {
    const d = rule.ends.date;
    if (!ISO_DATE.test(d) || addDaysIso(d, 0) !== d || d < rule.anchorDate) {
      throw new InvalidRecurrenceRule(`on_date inválida: ${d}`);
    }
  }
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Data local do n-ésimo dia da semana `weekday` (ISO 1–7) do mês, ou o último. */
export function weekdayPositionInMonth(year: number, month: number, weekday: number, position: MonthPosition): string {
  const iso = (d: number) => `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const firstDow = weekdayIsoOf(iso(1));
  const firstDay = 1 + ((weekday - firstDow + 7) % 7);
  if (position === 'last') {
    const dim = daysInMonth(year, month);
    let day = firstDay;
    while (day + 7 <= dim) day += 7;
    return iso(day);
  }
  return iso(firstDay + (position - 1) * 7);
}

/** Data local da ocorrência `sequence` (1 = âncora), sem considerar o fim da série. */
export function localDateOf(rule: RecurrenceRule, sequence: number): string {
  if (rule.frequency === 'monthly_by_weekday_position') {
    const [y, m] = rule.anchorDate.split('-').map(Number) as [number, number];
    const weekday = weekdayIsoOf(rule.anchorDate);
    const monthIndex = (m - 1) + (sequence - 1);
    const year = y + Math.floor(monthIndex / 12);
    const month = (monthIndex % 12) + 1;
    return weekdayPositionInMonth(year, month, weekday, rule.monthPosition!);
  }
  return addDaysIso(rule.anchorDate, (sequence - 1) * 7 * WEEKS[rule.frequency]);
}

/**
 * Converte a data e o horário locais para UTC. Hora que não existe no dia (início do horário de
 * verão) vai para o primeiro minuto válido depois do pulo; hora repetida (fim) fica no 1º instante.
 */
export function localToUtc(dateIso: string, localTime: string, timeZone: string): Date {
  const { hour, minute } = parseLocalTime(localTime);
  const exact = resolveLocalTimeUtc(dateIso, hour, minute, timeZone);
  if (exact) return exact;
  for (let shift = 1; shift <= 180; shift += 1) {
    const total = hour * 60 + minute + shift;
    if (total >= 24 * 60) break;
    const r = resolveLocalTimeUtc(dateIso, Math.floor(total / 60), total % 60, timeZone);
    if (r) return r;
  }
  throw new InvalidRecurrenceRule(`horário local inexistente: ${dateIso} ${localTime} ${timeZone}`);
}

function withinEnd(rule: RecurrenceRule, sequence: number, localDate: string): boolean {
  switch (rule.ends.kind) {
    case 'after_n':
      return sequence <= rule.ends.count;
    case 'on_date':
      return localDate <= rule.ends.date;
    case 'never':
      return true;
  }
}

/**
 * Até `count` ocorrências a partir da sequência `fromSequence` (inclusive), respeitando o fim da série.
 * Função pura e determinística: a mesma regra e a mesma sequência dão sempre a mesma ocorrência.
 */
export function expand(rule: RecurrenceRule, fromSequence: number, count: number): Occurrence[] {
  validateRule(rule);
  if (!Number.isInteger(fromSequence) || fromSequence < 1) {
    throw new InvalidRecurrenceRule(`fromSequence inválida: ${fromSequence}`);
  }
  const out: Occurrence[] = [];
  for (let seq = fromSequence; out.length < count; seq += 1) {
    const localDate = localDateOf(rule, seq);
    if (!withinEnd(rule, seq, localDate)) break;
    out.push({ sequence: seq, localDate, startUtc: localToUtc(localDate, rule.localTime, rule.timeZone) });
  }
  return out;
}

/** Primeira sequência cuja ocorrência começa em `at` ou depois (para completar as 4 futuras). */
export function firstSequenceAtOrAfter(rule: RecurrenceRule, at: Date): number | null {
  validateRule(rule);
  for (let seq = 1; seq <= 10_000; seq += 1) {
    const localDate = localDateOf(rule, seq);
    if (!withinEnd(rule, seq, localDate)) return null;
    if (localToUtc(localDate, rule.localTime, rule.timeZone).getTime() >= at.getTime()) return seq;
  }
  return null;
}

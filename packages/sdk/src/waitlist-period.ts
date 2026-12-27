import type { DayWindow, WaitlistEntry } from './generated/waitlist/client.ts';

/** Período e faixa do dia da fila de espera, iguais no app (C17) e na web (W19) (spec 014, REQ-FIL-001/002). */
export const WAITLIST_MAX_DAYS = 30;

/** Manhã, tarde e noite cobrem o dia inteiro, sem buraco entre elas. */
export const DAY_PARTS = {
  morning: { from: '00:00', to: '11:59' },
  afternoon: { from: '12:00', to: '17:59' },
  evening: { from: '18:00', to: '23:59' },
} as const satisfies Record<string, DayWindow>;
export type DayPart = keyof typeof DAY_PARTS;
/** Escolha do formulário: qualquer horário, uma parte do dia ou um horário específico. */
export type DayChoice = 'any' | DayPart | 'exact';
export const DAY_CHOICES: readonly DayChoice[] = ['any', 'morning', 'afternoon', 'evening', 'exact'];

export const isTime = (value: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** `day_window` da entrada; horário específico é uma faixa em que o começo é igual ao fim. */
export function dayWindowOf(choice: DayChoice, exactTime: string): DayWindow | null {
  if (choice === 'any') return null;
  return choice === 'exact' ? { from: exactTime, to: exactTime } : DAY_PARTS[choice];
}

/** Data de hoje no aparelho, mais `days` dias, em AAAA-MM-DD. */
export function localIsoDate(days = 0, now = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "28/11/2026" → "2026-11-28"; nulo se a data não existir. */
export function parseBrDate(value: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(`${iso}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}
export const brDate = (iso: string): string => iso.split('-').reverse().join('/');

type Translate = (key: string, vars?: Record<string, unknown>) => string;

type WaitlistWish = Pick<WaitlistEntry, 'period_from' | 'period_to' | 'day_window' | 'professional_name'>;

/** O que a entrada espera, como "28/11 a 05/12 · manhã · com Júlia". */
export function describeWaitlistWish(entry: WaitlistWish, t: Translate): string {
  const day = (iso: string) => brDate(iso).slice(0, 5);
  const w = entry.day_window;
  const part = w ? (Object.keys(DAY_PARTS) as DayPart[]).find((k) => DAY_PARTS[k].from === w.from && DAY_PARTS[k].to === w.to) : undefined;
  return [
    entry.period_from === entry.period_to ? day(entry.period_from) : t('waitlist.period', { from: day(entry.period_from), to: day(entry.period_to) }),
    ...(!w ? [] : [part ? t(`waitlist.day_${part}`).toLocaleLowerCase('pt-BR') : w.from === w.to ? t('waitlist.at_time', { time: w.from }) : t('waitlist.between', { from: w.from, to: w.to })]),
    ...(entry.professional_name ? [t('waitlist.with', { name: entry.professional_name.split(' ')[0] })] : []),
  ].join(' · ');
}

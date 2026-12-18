import { addDaysIso, weekdayIsoOf } from '@koovela/domain-time-grid';
import { InvalidRecurrenceRule, localDateOf, type MonthPosition, type RecurrenceRule, weekdayPositionInMonth } from './expand.ts';

/** Data (YYYY-MM-DD) e horário (HH:MM) locais de um instante no fuso IANA. */
export function utcToLocal(at: Date, timeZone: string): { readonly date: string; readonly time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

/**
 * Nova versão da regra que coloca a sequência `sequence` na data e no horário locais dados ("esta e as
 * próximas", spec 013 R5): a âncora recua `sequence - 1` intervalos, de modo que as sequências seguintes
 * continuam a numeração e o fim (`after_n`, `on_date`) vale como antes. Na frequência mensal, a posição
 * do dia da semana passa a ser a da nova data (a última semana do mês vira `last`).
 */
export function rebaseRule(rule: RecurrenceRule, sequence: number, localDate: string, localTime: string): RecurrenceRule {
  if (!Number.isInteger(sequence) || sequence < 1) throw new InvalidRecurrenceRule(`sequência inválida: ${sequence}`);
  let next: RecurrenceRule;
  if (rule.frequency === 'monthly_by_weekday_position') {
    const [y, m, d] = localDate.split('-').map(Number) as [number, number, number];
    const weekday = weekdayIsoOf(localDate);
    const position = monthPositionOfDay(y, m, d);
    const monthIndex = m - 1 - (sequence - 1);
    const year = y + Math.floor(monthIndex / 12);
    const month = (((monthIndex % 12) + 12) % 12) + 1;
    next = { ...rule, localTime, monthPosition: position, anchorDate: weekdayPositionInMonth(year, month, weekday, position) };
  } else {
    const weeks = { weekly: 1, every_2_weeks: 2, every_3_weeks: 3, every_4_weeks: 4 }[rule.frequency];
    next = { ...rule, localTime, anchorDate: addDaysIso(localDate, -(sequence - 1) * 7 * weeks) };
  }
  if (localDateOf(next, sequence) !== localDate) throw new InvalidRecurrenceRule(`a data ${localDate} não cabe na regra`);
  return next;
}

function monthPositionOfDay(year: number, month: number, day: number): MonthPosition {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day + 7 > daysInMonth) return 'last';
  return Math.ceil(day / 7) as MonthPosition;
}

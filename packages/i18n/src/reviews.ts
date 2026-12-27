/** Textos das avaliações públicas, iguais na web e no app (spec 016, REQ-AVA-012 a 014). */

/** 4.9 → "4,9". */
export const formatAverage = (average: number): string => average.toFixed(1).replace('.', ',');

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

/** Mês do atendimento: "2026-11" → "nov 2026". */
export function formatServiceMonth(serviceMonth: string): string {
  const [year, month] = serviceMonth.split('-');
  return `${MONTHS[Number(month) - 1] ?? month} ${year}`;
}

/** Dia da avaliação ou da resposta: "28 nov"; com hora, "28 nov, 10:20". */
export function formatReviewDay(iso: string, opts: { readonly timeZone?: string | undefined; readonly time?: boolean } = {}): string {
  const parts = new Intl.DateTimeFormat('pt-BR', { timeZone: opts.timeZone ?? 'America/Sao_Paulo', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const p = (type: string) => parts.find((x) => x.type === type)?.value ?? '';
  const day = `${Number(p('day'))} ${MONTHS[Number(p('month')) - 1]}`;
  return opts.time ? `${day}, ${p('hour')}:${p('minute')}` : day;
}

/** Prazo da decisão da moderação, no horário de Brasília: "1º dez", "3 dez". */
export const formatDeadline = (iso: string): string => formatReviewDay(iso).replace(/^1 /u, '1º ');

const DAY_MS = 86_400_000;

/** Dias de atraso, contados desde o primeiro minuto depois do prazo; 0 enquanto há prazo. */
export const daysLate = (dueAt: string, now: Date = new Date()): number => Math.max(0, Math.ceil((now.getTime() - Date.parse(dueAt)) / DAY_MS));

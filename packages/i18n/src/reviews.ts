/** Textos das avaliações públicas, iguais na web e no app (spec 016, REQ-AVA-012 a 014). */

/** 4.9 → "4,9". */
export const formatAverage = (average: number): string => average.toFixed(1).replace('.', ',');

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

/** Mês do atendimento: "2026-11" → "nov 2026". */
export function formatServiceMonth(serviceMonth: string): string {
  const [year, month] = serviceMonth.split('-');
  return `${MONTHS[Number(month) - 1] ?? month} ${year}`;
}

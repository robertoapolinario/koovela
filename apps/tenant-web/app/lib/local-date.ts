/**
 * Data civil local (YYYY-MM-DD) no fuso informado. Evita `toISOString().slice(0, 10)`,
 * que em UTC vira o dia seguinte a partir das 21h em America/Sao_Paulo.
 */
export function localDateIso(now: Date = new Date(), timeZone = 'America/Sao_Paulo'): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

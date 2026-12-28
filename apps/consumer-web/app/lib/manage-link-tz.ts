/**
 * Converte um valor de `<input type="datetime-local">` (`YYYY-MM-DDTHH:mm`) para ISO-8601 UTC
 * interpretando a hora local no fuso IANA do agendamento (e não no fuso do aparelho).
 */
export function localDateTimeToIsoWithZone(localValue: string, timeZone: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(localValue.trim());
  if (!m) return new Date(localValue).toISOString();
  const [, y, mo, d, h, mi, s = '0'] = m;
  const asUtcMs = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));

  const offsetAt = (ms: number): number => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(ms));
    const p = (type: string) => Number(parts.find((x) => x.type === type)?.value ?? 0);
    const zonedAsUtcMs = Date.UTC(p('year'), p('month') - 1, p('day'), p('hour'), p('minute'), p('second'));
    return zonedAsUtcMs - ms;
  };

  // Duas passadas tratam corretamente transições de horário de verão.
  const firstGuess = asUtcMs - offsetAt(asUtcMs);
  const finalMs = asUtcMs - offsetAt(firstGuess);
  return new Date(finalMs).toISOString();
}

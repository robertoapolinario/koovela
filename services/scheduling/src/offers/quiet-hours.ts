import { addDaysIso, localDateIsoOf } from '@koovela/domain-time-grid';

/**
 * Horário de silêncio padrão da 011 (REQ-NOT-013), no fuso da filial. Por enquanto nenhum negócio consegue mudá-lo:
 * a tela da 011 ainda não grava a escolha.
 */
const QUIET_START = '21:00';
const QUIET_END = '08:00';

const localClock = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);

/** Fim do silêncio em curso, ou nulo fora dele. */
export function quietUntil(now: Date, timeZone: string): Date | null {
  const clock = localClock(now, timeZone);
  if (clock >= QUIET_END && clock < QUIET_START) return null;
  const today = localDateIsoOf(now, timeZone);
  const day = clock >= QUIET_START ? addDaysIso(today, 1) : today;
  // Acha o instante pelo relógio local, sem supor o deslocamento do fuso.
  const guess = Date.parse(`${day}T${QUIET_END}:00.000Z`);
  for (let quarter = -14 * 4; quarter <= 14 * 4; quarter += 1) {
    const at = new Date(guess + quarter * 15 * 60_000);
    if (localDateIsoOf(at, timeZone) === day && localClock(at, timeZone) === QUIET_END) return at;
  }
  throw new Error(`fuso sem ${QUIET_END} em ${day}: ${timeZone}`);
}

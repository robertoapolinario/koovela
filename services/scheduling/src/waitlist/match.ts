import { localDateIsoOf } from '@koovela/domain-time-grid';
import type { DayWindow } from './entry.ts';

/** O que a entrada aceita: período e faixa no fuso da filial, e profissional (nulo é qualquer um). */
export interface WaitlistWish {
  readonly professionalId: string | null;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly dayWindow: DayWindow | null;
}

export const localTimeOf = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);

/** Início e profissional servem para a entrada? A faixa vale para o começo do atendimento, com as duas pontas inclusas. */
export function slotMatches(wish: WaitlistWish, slot: { readonly start: Date; readonly professionalId: string }, timeZone: string): boolean {
  if (wish.professionalId && wish.professionalId !== slot.professionalId) return false;
  const day = localDateIsoOf(slot.start, timeZone);
  if (day < wish.periodFrom || day > wish.periodTo) return false;
  if (!wish.dayWindow) return true;
  const time = localTimeOf(slot.start, timeZone);
  return time >= wish.dayWindow.from && time <= wish.dayWindow.to;
}

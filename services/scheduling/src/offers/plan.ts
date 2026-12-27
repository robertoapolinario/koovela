import { slotMatches, type WaitlistWish } from '../waitlist/match.ts';

/** Pessoas que disputam um horário na mesma rodada (REQ-FIL-012). */
export const ROUND_SIZE = 3;
/** Opções num aviso só para a mesma pessoa. */
export const MAX_OPTIONS = 3;

const MINUTE = 60_000;
/** Vaga a menos disto é urgente: sai na hora, mesmo no silêncio (D60). */
export const URGENT_MS = 3 * 60 * MINUTE;

export interface FreeSlot {
  readonly professionalId: string;
  readonly start: Date;
  readonly end: Date;
}

export interface RoundCandidate extends WaitlistWish {
  readonly entryId: string;
  readonly consumerId: string;
  /** Horários livres em que o serviço da entrada cabe inteiro, por ordem. */
  readonly slots: readonly FreeSlot[];
  /** Horários que esta pessoa não pode receber: já ofertados a ela, ou que ela mesma cancelou. */
  refuses(slot: FreeSlot): boolean;
}

export interface PlannedOffer {
  readonly entryId: string;
  readonly consumerId: string;
  readonly expiresAt: Date;
  readonly options: readonly FreeSlot[];
}

export const overlaps = (a: FreeSlot, b: FreeSlot): boolean => a.professionalId === b.professionalId && a.start < b.end && b.start < a.end;

/** 15 minutos para aceitar, 5 se começa em menos de 2 h, e nunca depois do início (REQ-FIL-012). */
export function offerDeadline(start: Date, now: Date): Date {
  const minutes = start.getTime() - now.getTime() < 120 * MINUTE ? 5 : 15;
  return new Date(Math.min(now.getTime() + minutes * MINUTE, start.getTime()));
}

/**
 * Monta uma rodada: percorre a fila por ordem de chegada e dá a cada pessoa até três horários, com no máximo três
 * pessoas por horário. Horário com oferta ainda no prazo espera a rodada em curso terminar.
 */
export function planRound(input: {
  readonly now: Date;
  readonly timeZone: string;
  readonly quietEnd: Date | null;
  readonly live: readonly FreeSlot[];
  readonly candidates: readonly RoundCandidate[];
}): { readonly offers: readonly PlannedOffer[]; readonly waitsForQuietEnd: boolean } {
  const taken: { readonly slot: FreeSlot; readonly consumerId: string }[] = [];
  const invited = new Set<string>();
  const offers: PlannedOffer[] = [];
  let waitsForQuietEnd = false;

  for (const c of input.candidates) {
    if (invited.has(c.consumerId)) continue;
    const options: FreeSlot[] = [];
    for (const slot of c.slots) {
      if (options.length === MAX_OPTIONS) break;
      if (!slotMatches(c, slot, input.timeZone) || c.refuses(slot) || input.live.some((l) => overlaps(l, slot))) continue;
      if (new Set(taken.filter((t) => overlaps(t.slot, slot)).map((t) => t.consumerId)).size >= ROUND_SIZE) continue;
      if (input.quietEnd && slot.start.getTime() - input.now.getTime() >= URGENT_MS) {
        waitsForQuietEnd = true;
        continue;
      }
      options.push(slot);
    }
    const [first] = options;
    if (!first) continue;
    invited.add(c.consumerId);
    for (const slot of options) taken.push({ slot, consumerId: c.consumerId });
    offers.push({ entryId: c.entryId, consumerId: c.consumerId, expiresAt: offerDeadline(first.start, input.now), options });
  }
  return { offers, waitsForQuietEnd };
}

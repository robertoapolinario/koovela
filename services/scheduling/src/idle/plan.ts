import { localDateIsoOf } from '@koovela/domain-time-grid';
import { offerDeadline, overlaps, ROUND_SIZE, type FreeSlot } from '../offers/plan.ts';
import { localTimeOf } from '../waitlist/match.ts';
import type { IdleRule } from './rule.ts';

/** Quem pode receber uma oferta de horário ocioso, com o serviço que ela já fez ali ou espera na fila. */
export interface IdleCandidate {
  readonly consumerId: string;
  readonly itemKind: 'service' | 'combo';
  readonly itemId: string;
  /** Última oferta de horário ocioso recebida deste negócio; nula se nunca recebeu. */
  readonly lastOfferAt: Date | null;
  /** Último atendimento concluído na filial; nulo para quem só está na fila. */
  readonly lastVisitAt: Date | null;
  refuses(slot: FreeSlot): boolean;
}

export interface PlannedIdleOffer {
  readonly candidate: IdleCandidate;
  readonly slot: FreeSlot;
  readonly expiresAt: Date;
}

/** O início cabe no que a regra escolheu: antecedência, profissional, dia da semana e faixa, no fuso da filial. */
export function ruleAllows(rule: IdleRule, slot: FreeSlot, now: Date, timeZone: string): boolean {
  const lead = slot.start.getTime() - now.getTime();
  if (lead < rule.lead_min_hours * 3_600_000 || lead > rule.lead_max_hours * 3_600_000) return false;
  if (rule.professional_ids.length > 0 && !rule.professional_ids.includes(slot.professionalId)) return false;
  const weekday = new Date(`${localDateIsoOf(slot.start, timeZone)}T12:00:00Z`).getUTCDay() || 7;
  if (rule.weekdays.length > 0 && !rule.weekdays.includes(weekday)) return false;
  const time = localTimeOf(slot.start, timeZone);
  return rule.time_windows.length === 0 || rule.time_windows.some((w) => time >= w.from && time < w.to);
}

/**
 * Escolhe um horário por pessoa, com no máximo três pessoas por horário. Recebe primeiro quem está há mais tempo sem
 * uma oferta destas e, no empate, quem foi atendido há menos tempo. Horário com oferta no prazo espera ela terminar.
 */
export function planIdleOffers(input: {
  readonly now: Date;
  readonly candidates: readonly IdleCandidate[];
  readonly slotsOf: (c: IdleCandidate) => readonly FreeSlot[];
  readonly live: readonly FreeSlot[];
}): PlannedIdleOffer[] {
  const time = (d: Date | null) => d?.getTime() ?? 0;
  const order = [...input.candidates].sort((a, b) => time(a.lastOfferAt) - time(b.lastOfferAt) || time(b.lastVisitAt) - time(a.lastVisitAt) || a.consumerId.localeCompare(b.consumerId));
  const offers: PlannedIdleOffer[] = [];
  for (const candidate of order) {
    const slot = input
      .slotsOf(candidate)
      .find((s) => !candidate.refuses(s) && !input.live.some((l) => overlaps(l, s)) && offers.filter((o) => overlaps(o.slot, s)).length < ROUND_SIZE);
    if (slot) offers.push({ candidate, slot, expiresAt: offerDeadline(slot.start, input.now) });
  }
  return offers;
}

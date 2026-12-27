import type { Money, Offer, OfferOption } from './generated/waitlist/client.ts';

/** Vaga ofertada pela fila de espera, igual no app (C17) e na web (W19) (spec 014, REQ-FIL-013). */

const brl = (money: Money) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: money.currency }).format(Number(money.amount_cents) / 100);

/** "Sáb, 28 nov · 09:00", no fuso da filial. */
export function offerStart(option: Pick<OfferOption, 'start_at'>, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('pt-BR', { timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(option.start_at));
  const p = (type: string) => (parts.find((x) => x.type === type)?.value ?? '').replace('.', '');
  const weekday = p('weekday');
  return `${weekday.charAt(0).toLocaleUpperCase('pt-BR')}${weekday.slice(1)}, ${p('day')} ${p('month')} · ${p('hour')}:${p('minute')}`;
}

const percent = (bps: number) => new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(bps / 100);

/** "Corte + Escova · Studio Bela · R$ 170,00", com "(-20%)" no horário ocioso; sem preço quando o negócio não publica. */
export function offerSummary(offer: Pick<Offer, 'item_name' | 'business_name' | 'price' | 'discount_bps'>): string {
  const discount = offer.discount_bps ? ` (-${percent(offer.discount_bps)}%)` : '';
  return [offer.item_name, offer.business_name, ...(offer.price ? [`${brl(offer.price)}${discount}`] : [])].join(' · ');
}

/** Oferta de horário ocioso: vai também para quem não está na fila, então a tela não diz que a pessoa continua nela. */
export const isIdleOffer = (offer: Pick<Offer, 'discount_bps'>): boolean => Boolean(offer.discount_bps);

export const offerDeposit = (offer: Pick<Offer, 'deposit'>): string | null => (offer.deposit ? brl(offer.deposit) : null);

export const offerSecondsLeft = (offer: Pick<Offer, 'expires_at'>, now = Date.now()): number => Math.max(0, Math.ceil((Date.parse(offer.expires_at) - now) / 1000));

export type OfferClosed = 'filled' | 'expired';

/** Vaga perdida ou vencida: não é erro da pessoa, que continua na fila. Outra recusa (limite, login) devolve nulo. */
export function offerClosedReason(status: number, code: string | undefined): OfferClosed | null {
  if (code === 'offer.slot_already_filled') return 'filled';
  return status === 410 || status === 404 ? 'expired' : null;
}

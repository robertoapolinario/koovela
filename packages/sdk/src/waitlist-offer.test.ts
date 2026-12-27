import { expect, it } from 'vitest';
import { isIdleOffer, offerSummary } from './waitlist-offer.ts';

const offer = { item_name: 'Corte + Escova', business_name: 'Studio Bela', price: { amount_cents: 14450, currency: 'BRL' as const } };
const plain = (s: string) => s.replace(/\u00a0/g, ' ');

it('mostra o desconto só na oferta de horário ocioso', () => {
  expect(plain(offerSummary(offer))).toBe('Corte + Escova · Studio Bela · R$ 144,50');
  expect(plain(offerSummary({ ...offer, discount_bps: 1500 }))).toBe('Corte + Escova · Studio Bela · R$ 144,50 (-15%)');
  expect(plain(offerSummary({ ...offer, discount_bps: 1250 }))).toContain('(-12,5%)');
  expect([isIdleOffer({}), isIdleOffer({ discount_bps: 1500 })]).toEqual([false, true]);
});

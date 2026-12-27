import { expect, it } from 'vitest';
import { offerUnsubscribeSecret, signOfferUnsubscribe, verifyOfferUnsubscribe, type OfferUnsubscribeTarget } from './offer-unsubscribe.ts';

const secret = offerUnsubscribeSecret('chave-de-teste');
const target: OfferUnsubscribeTarget = {
  tenantId: '01900000-0000-7000-8000-000000000001',
  consumerId: '01900000-0000-7000-8000-000000000002',
  businessId: '01900000-0000-7000-8000-000000000003',
  channel: 'email',
};

it('o link volta ao mesmo destino e cabe no parâmetro da rota', () => {
  const signed = signOfferUnsubscribe(target, secret);
  expect(signed.length).toBeLessThanOrEqual(100);
  expect(verifyOfferUnsubscribe(signed, secret)).toEqual(target);
});

it('link alterado, de outra chave ou malformado não vale', () => {
  const signed = signOfferUnsubscribe(target, secret);
  const other = signOfferUnsubscribe({ ...target, channel: 'sms' }, secret);
  for (const bad of [`${other.slice(0, 66)}${signed.slice(66)}`, `${signed}A`, signed.slice(1), '', 'não é link']) expect(verifyOfferUnsubscribe(bad, secret)).toBeNull();
  expect(verifyOfferUnsubscribe(signed, offerUnsubscribeSecret('outra'))).toBeNull();
});

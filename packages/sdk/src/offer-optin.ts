import type { OfferChannel } from './generated/waitlist/client.ts';

/** Consentimento de ofertas de horário com desconto, igual no app (C12, C18) e na web (W14, W20) (spec 014, REQ-FIL-041). */
export const OFFER_OPTIN_CHANNELS = ['push', 'sms', 'email'] as const satisfies readonly OfferChannel[];

/** Versão do texto que a pessoa leu (REQ-FIL-042): mude ao mudar o sentido do texto em `offer_optin` no pt-BR.json. */
export const OFFER_OPTIN_TEXT = { confirmation: 'offers-confirmation-1', profile: 'offers-profile-1' } as const;

/** Liga o canal se estava desligado, e desliga se estava ligado. */
export const toggleOfferChannel = (on: readonly OfferChannel[], channel: OfferChannel): OfferChannel[] => OFFER_OPTIN_CHANNELS.filter((c) => (c === channel ? !on.includes(c) : on.includes(c)));

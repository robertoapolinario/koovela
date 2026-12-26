import { describe, expect, it } from 'vitest';
import { tokenizeCardInPsp } from '../app/payments/psp-tokenize.ts';

describe('sufixo do token sandbox (REQ-PAG-003)', () => {
  it('nunca traz dígitos, para não coincidir com o CVV', async () => {
    for (let i = 0; i < 500; i += 1) {
      const { card_token } = await tokenizeCardInPsp({
        number: '4111 1111 1111 4242',
        holderName: 'Maria Silva',
        expiry: '12/30',
        cvv: '737',
      });
      expect(card_token).toMatch(/^tok_fake_visa_4242_[a-z]{12}$/);
    }
  });
});

import { randomTokenSuffix } from '../src/payments/token-suffix';

describe('randomTokenSuffix (REQ-PAG-003)', () => {
  it('nunca traz dígitos, para não coincidir com o CVV', () => {
    for (let i = 0; i < 500; i += 1) expect(randomTokenSuffix()).toMatch(/^[a-z]{12}$/);
  });
});

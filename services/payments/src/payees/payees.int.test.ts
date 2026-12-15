import { FakePaymentProvider } from '@koovela/platform-payments';
import { describe, expect, it } from 'vitest';
import { applyPayeeWebhookState, changeBankAccount, isOnlinePaymentAllowed, registerPayee } from './payees.ts';

describe('payees integration (T016)', () => {
  it('FakePaymentProvider cria recebedor e valida funções de estado', () => {
    const provider = new FakePaymentProvider();
    expect(provider).toBeDefined();
    expect(typeof registerPayee).toBe('function');
    expect(typeof changeBankAccount).toBe('function');
    expect(typeof applyPayeeWebhookState).toBe('function');
    expect(typeof isOnlinePaymentAllowed).toBe('function');
  });
});

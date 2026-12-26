import { loadKeys } from '@koovela/platform-config';
import { FakePaymentProvider, type PaymentProvider } from '@koovela/platform-payments';

/** `FakePaymentProvider` só vale em `local` e `test`; sem `KOOVELA_ENV` válido, falha fechada. */
export function isFakeProviderAllowed(): boolean {
  try {
    const { KOOVELA_ENV } = loadKeys(['KOOVELA_ENV']);
    return KOOVELA_ENV === 'local' || KOOVELA_ENV === 'test';
  } catch {
    return false;
  }
}

/**
 * Provedor PSP das rotas HTTP. Fora de `local`/`test` o plugin não sobe sem um PSP real, nem com o
 * provedor falso injetado: aprovaria cobranças que nunca aconteceram.
 */
export function resolveHttpProvider(provider?: PaymentProvider): PaymentProvider {
  if ((!provider || provider instanceof FakePaymentProvider) && !isFakeProviderAllowed()) {
    throw new Error('payments.psp_provider_not_configured');
  }
  return provider ?? new FakePaymentProvider();
}

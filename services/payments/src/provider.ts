import { loadKeys } from '@koovela/platform-config';
import { FakePaymentProvider, PspUnavailableError, type PaymentProvider } from '@koovela/platform-payments';

/** `FakePaymentProvider` só vale em `local` e `test`; sem `KOOVELA_ENV` válido, falha fechada. */
export function isFakeProviderAllowed(): boolean {
  try {
    const { KOOVELA_ENV } = loadKeys(['KOOVELA_ENV']);
    return KOOVELA_ENV === 'local' || KOOVELA_ENV === 'test';
  } catch {
    return false;
  }
}

/** Sem PSP configurado: cada operação responde como PSP fora do ar, e nenhum webhook é aceito. */
class UnconfiguredPaymentProvider implements PaymentProvider {
  readonly name = 'unconfigured';
  createRecipient = this.unavailable;
  createPayment = this.unavailable;
  getPaymentStatus = this.unavailable;
  deleteCardToken = this.unavailable;
  refundPayment = this.unavailable;
  getStatement = this.unavailable;

  verifyWebhookSignature(): boolean {
    return false;
  }

  parseWebhookEvent(): never {
    throw new PspUnavailableError('PSP provider not configured');
  }

  private async unavailable(): Promise<never> {
    throw new PspUnavailableError('PSP provider not configured');
  }
}

/**
 * Provedor PSP das rotas HTTP. Fora de `local`/`test` o falso é recusado, porque aprovaria cobranças que nunca
 * aconteceram. Sem PSP (T010), o domínio sobe e a cobrança online responde 503, para não derrubar o runtime
 * inteiro, que também serve agenda e catálogo.
 */
export function resolveHttpProvider(provider?: PaymentProvider): PaymentProvider {
  if (isFakeProviderAllowed()) return provider ?? new FakePaymentProvider();
  if (provider instanceof FakePaymentProvider) throw new Error('payments.fake_provider_not_allowed');
  return provider ?? new UnconfiguredPaymentProvider();
}

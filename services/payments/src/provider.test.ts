import { FakePaymentProvider, type PaymentProvider } from '@koovela/platform-payments';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { paymentsPlugin } from './index.ts';
import { resolveHttpProvider } from './provider.ts';

/** PSP real ainda não existe (T010): um objeto que não é o provedor falso basta para provar a passagem. */
const realProvider = { name: 'psp-real' } as unknown as PaymentProvider;

async function boot(provider?: PaymentProvider): Promise<void> {
  const app = Fastify();
  try {
    await app.register(paymentsPlugin, { ...(provider ? { provider } : {}), gatewayToken: () => 'gw' });
    await app.ready();
  } finally {
    await app.close();
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('paymentsPlugin recusa o provedor falso fora de local e teste', () => {
  it.each(['dev', 'production'])('em %s não sobe sem PSP nem com o provedor falso injetado', async (env) => {
    vi.stubEnv('KOOVELA_ENV', env);
    await expect(boot()).rejects.toThrow('payments.psp_provider_not_configured');
    await expect(boot(new FakePaymentProvider())).rejects.toThrow('payments.psp_provider_not_configured');
  });

  it('sem KOOVELA_ENV falha fechado', async () => {
    vi.stubEnv('KOOVELA_ENV', undefined);
    await expect(boot()).rejects.toThrow('payments.psp_provider_not_configured');
  });

  it.each(['local', 'test'])('em %s sobe com o provedor falso', async (env) => {
    vi.stubEnv('KOOVELA_ENV', env);
    await expect(boot()).resolves.toBeUndefined();
    expect(resolveHttpProvider()).toBeInstanceOf(FakePaymentProvider);
  });

  it('fora de local e teste aceita um PSP que não é o falso', () => {
    vi.stubEnv('KOOVELA_ENV', 'production');
    expect(resolveHttpProvider(realProvider)).toBe(realProvider);
  });
});

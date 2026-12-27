import { money } from '@koovela/platform-money';
import { FakePaymentProvider, PspUnavailableError, type PaymentProvider } from '@koovela/platform-payments';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerPayeeRoutes } from './http/payees.ts';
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

describe('paymentsPlugin só aceita o provedor simulado em local, teste e dev (D63)', () => {
  it.each(['production', undefined])('com KOOVELA_ENV=%s recusa o provedor falso injetado', async (env) => {
    vi.stubEnv('KOOVELA_ENV', env);
    await expect(boot(new FakePaymentProvider())).rejects.toThrow('payments.fake_provider_not_allowed');
  });

  it.each(['production', undefined])('com KOOVELA_ENV=%s e sem PSP sobe, mas não cobra nem aceita webhook', async (env) => {
    vi.stubEnv('KOOVELA_ENV', env);
    await expect(boot()).resolves.toBeUndefined();
    const provider = resolveHttpProvider();
    await expect(
      provider.createPayment({ idempotencyKey: 'k', amountCents: money(1000n), method: 'pix', splits: [] }),
    ).rejects.toBeInstanceOf(PspUnavailableError);
    await expect(provider.deleteCardToken('tok')).rejects.toBeInstanceOf(PspUnavailableError);
    expect(provider.verifyWebhookSignature('{}', 'sig', '')).toBe(false);
  });

  it('sem PSP, o cadastro de recebedor responde 503 em vez de erro interno', async () => {
    vi.stubEnv('KOOVELA_ENV', 'production');
    const app = Fastify();
    registerPayeeRoutes(app, {
      tenantDb: () => ({}) as never,
      provider: resolveHttpProvider(),
      gatewayToken: () => 'gw',
    } as never);
    const id = '01950000-0000-7000-8000-000000000011';
    const res = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payees',
      headers: {
        [GATEWAY_TOKEN_HEADER]: 'gw',
        [TENANT_HEADER]: id,
        [ROLES_HEADER]: 'owner',
        [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: id, session_id: id, auth_time: 0, tenant_id: id }),
      },
      payload: {
        level: 'business',
        owner_ref: id,
        holder_kind: 'pj',
        holder_name: 'Studio Ltda',
        holder_document: '11222333000181',
        bank_account: { bank_code: '341', branch: '1234', account: '56789', type: 'checking' },
      },
    });
    await app.close();
    expect([res.statusCode, res.json().code]).toEqual([503, 'payments.psp_unavailable']);
  });

  it.each(['local', 'test', 'dev'])('em %s sobe com o provedor falso', async (env) => {
    vi.stubEnv('KOOVELA_ENV', env);
    await expect(boot()).resolves.toBeUndefined();
    expect(resolveHttpProvider()).toBeInstanceOf(FakePaymentProvider);
  });

  it('em produção aceita um PSP que não é o simulado', () => {
    vi.stubEnv('KOOVELA_ENV', 'production');
    expect(resolveHttpProvider(realProvider)).toBe(realProvider);
  });
});

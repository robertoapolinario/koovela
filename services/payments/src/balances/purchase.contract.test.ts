import { AppError } from '@koovela/platform-errors';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import { BuyPackageResponse, ListMyBalancesResponse } from '@koovela/sdk/zod/payments';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { httpCatalogPackageClient } from '../clients/catalog.ts';
import { registerBalanceRoutes, type BuyPackageHttpInput } from '../http/balances.ts';

const GW = 'gw-pkg-contract-secret';
const SVC = 'svc-pkg-contract-secret-0123456789';
const TENANT = '01950000-0000-7000-8000-000000000001';
const PACKAGE = '01950000-0000-7000-8000-000000000077';
const ACCOUNT = '01950000-0000-7000-8000-000000000088';
const CONSUMER = '01950000-0000-7000-8000-000000000099';

function buildApp(opts: { enabled?: boolean; kill?: boolean } = {}) {
  const calls: BuyPackageHttpInput[] = [];
  const app = Fastify();
  app.setErrorHandler((err, _req, reply) => {
    const e = err as AppError;
    void reply.status(e.status ?? 500).send({ code: e.code });
  });
  registerBalanceRoutes(app, {
    tenantDb: () => ({}) as never,
    gatewayToken: () => GW,
    serviceToken: () => SVC,
    isPaymentsEnabled: opts.enabled !== undefined ? () => opts.enabled! : undefined,
    isCheckoutKillActive: opts.kill !== undefined ? () => opts.kill! : undefined,
    ops: {
      apply: async (_t, input) => ({
        account_id: input.accountId,
        balance: 5,
        reserved: 1,
        available: 4,
        expires_at: null,
      }),
      listMine: async () => [
        {
          account_id: ACCOUNT,
          balance: 4,
          reserved: 1,
          available: 3,
          used: 1,
          package_name: 'Pacote 5 Cortes',
          expires_at: '2027-06-30T03:00:00.000Z',
        },
      ],
    },
    buyPackage: async (input) => {
      calls.push(input);
      return {
        payment_id: 'pmt_abcdef_1234567_8901234',
        state: input.method === 'card' ? 'approved' : 'pending',
        method: input.method,
        amount: { amount_cents: 25000, currency: 'BRL' },
        ...(input.method === 'pix'
          ? {
              pix: {
                qr_code_svg: '<svg/>',
                copy_paste: '00020101',
                expires_at: '2026-12-20T12:30:00.000Z',
              },
            }
          : { credited_account_id: ACCOUNT }),
      };
    },
  });
  return { app, calls };
}

const consumerHeaders = (extra: Record<string, string> = {}) => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  'x-tenant-id': TENANT,
  [ACTOR_HEADER]: encodeActor({
    kind: 'consumer',
    subject_id: CONSUMER,
    session_id: CONSUMER,
    auth_time: 0,
    tenant_id: TENANT,
  } as never),
  [ROLES_HEADER]: 'consumer',
  'idempotency-key': 'idem-pkg-contract-01',
  ...extra,
});

describe('contrato HTTP: buyPackage e listMyBalances enriquecido (T056/T078/T079)', () => {
  it('POST /v1/consumer/packages/{id}/payments valida cartão, pix, idempotência e flags conforme OpenAPI', async () => {
    const { app, calls } = buildApp();
    const url = `/v1/consumer/packages/${PACKAGE}/payments`;

    const card = await app.inject({
      method: 'POST',
      url,
      headers: consumerHeaders(),
      payload: { method: 'card', card_token: 'tok_visa_1' },
    });
    expect(card.statusCode).toBe(201);
    expect(BuyPackageResponse.safeParse(card.json()).success).toBe(true);
    expect(card.json()).toMatchObject({ state: 'approved', credited_account_id: ACCOUNT });

    const pix = await app.inject({
      method: 'POST',
      url,
      headers: consumerHeaders({ 'idempotency-key': 'idem-pkg-contract-02' }),
      payload: { method: 'pix' },
    });
    expect(pix.statusCode).toBe(201);
    expect(BuyPackageResponse.safeParse(pix.json()).success).toBe(true);
    expect(pix.json()).toMatchObject({ state: 'pending', method: 'pix' });
    expect(calls).toHaveLength(2);

    // Card without token or saved card → 422 platform.validation_failed.
    const noToken = await app.inject({ method: 'POST', url, headers: consumerHeaders(), payload: { method: 'card' } });
    expect(noToken.statusCode).toBe(422);
    expect(noToken.json()).toEqual({ code: 'platform.validation_failed' });

    // Missing Idempotency-Key → 422 platform.validation_failed.
    const { 'idempotency-key': _drop, ...noIdem } = consumerHeaders();
    const noIdemRes = await app.inject({ method: 'POST', url, headers: noIdem, payload: { method: 'pix' } });
    expect(noIdemRes.statusCode).toBe(422);
    expect(noIdemRes.json()).toEqual({ code: 'platform.validation_failed' });

    // Wrong gateway token → 401.
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          headers: consumerHeaders({ [GATEWAY_TOKEN_HEADER]: 'bad' }),
          payload: { method: 'pix' },
        })
      ).statusCode,
    ).toBe(401);

    // Feature flags disabled / kill-switch.
    const disabled = buildApp({ enabled: false }).app;
    expect(
      (await disabled.inject({ method: 'POST', url, headers: consumerHeaders(), payload: { method: 'pix' } }))
        .statusCode,
    ).toBe(403);
    const killed = buildApp({ kill: true }).app;
    expect(
      (await killed.inject({ method: 'POST', url, headers: consumerHeaders(), payload: { method: 'pix' } }))
        .statusCode,
    ).toBe(503);
  });

  it('GET /v1/consumer/businesses/{slug}/balances retorna used e package_name conforme OpenAPI', async () => {
    const { app } = buildApp();
    const res = await app.inject({
      method: 'GET',
      url: '/v1/consumer/businesses/studio-ana/balances',
      headers: consumerHeaders(),
    });
    expect(res.statusCode).toBe(200);
    expect(ListMyBalancesResponse.safeParse(res.json()).success).toBe(true);
    expect(res.json()).toEqual({
      items: [
        {
          account_id: ACCOUNT,
          balance: 4,
          reserved: 1,
          available: 3,
          used: 1,
          package_name: 'Pacote 5 Cortes',
          expires_at: '2027-06-30T03:00:00.000Z',
        },
      ],
    });
  });

  it('httpCatalogPackageClient valida amount_cents inteiro e rejeita malformados com 503', async () => {
    const origFetch = globalThis.fetch;
    try {
      const client = httpCatalogPackageClient({
        baseUrl: 'http://catalog.internal',
        token: () => 'svc-tok',
      });
      const mockPrice = (price: unknown) => {
        globalThis.fetch = vi.fn(async () =>
          new Response(
            JSON.stringify({
              package_id: PACKAGE,
              package_version_id: ACCOUNT,
              business_id: TENANT,
              name: 'Pacote Teste',
              sessions: 5,
              price: { amount_cents: price, currency: 'BRL' },
              scope: 'all_branches',
              sell_channel: 'online_and_on_site',
              state: 'active',
              validity_days: 90,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        ) as unknown as typeof fetch;
      };

      mockPrice('25000');
      expect((await client.getPackageForPurchase(TENANT, PACKAGE))?.price_cents).toBe(25_000n);
      mockPrice(25_000);
      expect((await client.getPackageForPurchase(TENANT, PACKAGE))?.price_cents).toBe(25_000n);

      for (const bad of ['12.34', '-100', 'abc', 12.5, Number.NaN, null]) {
        mockPrice(bad);
        await expect(client.getPackageForPurchase(TENANT, PACKAGE)).rejects.toMatchObject({
          code: 'platform.dependency_unavailable',
          status: 503,
        });
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

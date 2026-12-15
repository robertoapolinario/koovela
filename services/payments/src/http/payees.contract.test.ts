import { FakePaymentProvider } from '@koovela/platform-payments';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerPayeeRoutes } from './payees.ts';

describe('payees HTTP contract (T015)', () => {
  it('rejeita sem credencial de gateway com 401', async () => {
    const app = Fastify();
    registerPayeeRoutes(app, {
      tenantDb: () => ({}) as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => 'gw-secret',
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/tenant/payees',
      payload: {},
    });
    expect(res.statusCode).toBe(401);
  });
});

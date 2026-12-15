import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerAdminFeeRoutes } from './admin-fees.ts';

describe('/v1/admin/payments/fee-config (T013)', () => {
  it('rejeita sem papel finance_ops/sre com 403', async () => {
    const app = Fastify();
    registerAdminFeeRoutes(app, { gatewayToken: () => 'gw' });
    const res = await app.inject({ method: 'GET', url: '/v1/admin/payments/fee-config' });
    expect(res.statusCode).toBe(403);
  });
});

import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { manageLinkRatePlugin } from './manage-link-rate.ts';

describe('manageLinkRatePlugin (T028)', () => {
  it('allows up to 50 requests per IP and returns 429 on the 51st', async () => {
    const app = Fastify({ logger: false });
    manageLinkRatePlugin(app);
    app.get('/v1/a/:token', async () => ({ ok: true }));
    app.get('/v1/other', async () => ({ ok: true }));

    for (let i = 0; i < 50; i += 1) {
      const res = await app.inject({ method: 'GET', url: '/v1/a/tok123', remoteAddress: '10.0.0.1' });
      expect(res.statusCode).toBe(200);
    }

    const blocked = await app.inject({ method: 'GET', url: '/v1/a/tok123', remoteAddress: '10.0.0.1' });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();

    // Another IP is not affected
    const otherIp = await app.inject({ method: 'GET', url: '/v1/a/tok123', remoteAddress: '10.0.0.2' });
    expect(otherIp.statusCode).toBe(200);

    // Non-manage-link routes are not rate-limited by this plugin
    const otherRoute = await app.inject({ method: 'GET', url: '/v1/other', remoteAddress: '10.0.0.1' });
    expect(otherRoute.statusCode).toBe(200);

    await app.close();
  });
});

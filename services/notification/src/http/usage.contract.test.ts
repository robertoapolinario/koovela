import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerTenantRoutes } from './tenant.ts';
import { NotificationUsageTracker } from '../usage/usage.ts';

describe('usage HTTP contract (T046)', () => {
  it('supports getUsage via GET /v1/tenant/notification-usage', async () => {
    const app = Fastify({ logger: false });
    const tracker = new NotificationUsageTracker();
    tracker.recordAttempt('t-1', '2026-12-14', 'sms');
    registerTenantRoutes(app, tracker);

    const res = await app.inject({
      method: 'GET',
      url: '/v1/tenant/notification-usage?date=2026-12-14',
      headers: { 'x-tenant-id': 't-1' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      tenantId: 't-1',
      items: [{ tenantId: 't-1', date: '2026-12-14', channel: 'sms', sent: 1, billable: 1 }],
    });

    await app.close();
  });
});

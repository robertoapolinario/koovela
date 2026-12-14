import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { NotificationUsageTracker } from '../usage/usage.ts';

const TenantSettingsSchema = z.object({
  reminders: z.array(z.number().int().min(30).max(4320)).max(3),
  quietStart: z.string().regex(/^\d{2}:\d{2}$/).default('21:00'),
  quietEnd: z.string().regex(/^\d{2}:\d{2}$/).default('08:00'),
  shortNote: z.string().max(60).optional(),
  discreetServiceIds: z.array(z.string().uuid()).default([]),
});

export function registerTenantRoutes(
  app: FastifyInstance,
  usageTracker: NotificationUsageTracker = new NotificationUsageTracker(),
): void {
  app.put('/v1/tenant/notification-settings', async (request, reply) => {
    const parsed = TenantSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_settings', details: parsed.error.flatten() });
    }
    return reply.code(200).send({ updated: true, settings: parsed.data });
  });

  app.get('/v1/tenant/notification-usage', async (request, reply) => {
    const query = request.query as { date?: string };
    const tenantId = (request.headers['x-tenant-id'] as string | undefined) ?? 'default';
    const items = usageTracker.getTenantUsage(tenantId, query.date);
    return reply.code(200).send({ tenantId, items });
  });
}

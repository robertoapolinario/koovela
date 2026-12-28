import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { uuidToBin } from '@koovela/platform-tenancy';
import { fromJson } from '../db.ts';
import { DEFAULT_SETTINGS } from '../reminders/schedule.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { NotificationUsageTracker } from '../usage/usage.ts';
import { roleCaller } from './caller.ts';

const TimeSchema = z.string().regex(/^\d{2}:\d{2}$/);
const ReminderMinutesSchema = z.array(z.number().int().min(30).max(4320)).max(3);

const TenantSettingsSchema = z
  .object({
    business_id: z.string().uuid().optional(),
    reminders: ReminderMinutesSchema.optional(),
    reminders_minutes_before: ReminderMinutesSchema.optional(),
    quietStart: TimeSchema.optional(),
    quietEnd: TimeSchema.optional(),
    quiet_hours: z.object({ start: TimeSchema, end: TimeSchema }).optional(),
    shortNote: z.string().max(140).optional(),
    short_note: z.string().max(140).optional(),
    discreetServiceIds: z.array(z.string().uuid()).optional(),
    discreet_service_ids: z.array(z.string().uuid()).optional(),
    owner_daily_digest: z.boolean().optional(),
  })
  .refine((v) => v.reminders !== undefined || v.reminders_minutes_before !== undefined, {
    message: 'reminders_minutes_before é obrigatório',
  });

export interface TenantRoutesDeps {
  readonly spaces: NotificationSpaces;
  readonly gatewayToken: string | undefined;
}

export function registerTenantRoutes(
  app: FastifyInstance,
  usageTracker: NotificationUsageTracker = new NotificationUsageTracker(),
  deps?: TenantRoutesDeps,
): void {
  app.get('/v1/tenant/notification-settings', async (request, reply) => {
    const caller = deps
      ? roleCaller(request, deps.gatewayToken, ['owner', 'manager'], { requireTenant: true })
      : null;

    if (deps && caller?.tenantId) {
      const tdb = deps.spaces.tenant(caller.tenantId);
      const row = await tdb
        .selectFrom('notification_settings')
        .selectAll()
        .where('tenant_id', '=', uuidToBin(caller.tenantId))
        .executeTakeFirst();

      if (row) {
        return reply.code(200).send({
          settings: {
            reminders_minutes_before: fromJson<number[]>(row.reminders),
            quiet_hours: { start: row.quiet_start, end: row.quiet_end },
            short_note: row.short_note,
            discreet_service_ids: fromJson<string[]>(row.discreet_service_ids),
          },
        });
      }
    }

    return reply.code(200).send({
      settings: {
        reminders_minutes_before: [...DEFAULT_SETTINGS.remindersMinutes],
        quiet_hours: {
          start: `${String(DEFAULT_SETTINGS.quietStartHour).padStart(2, '0')}:00`,
          end: `${String(DEFAULT_SETTINGS.quietEndHour).padStart(2, '0')}:00`,
        },
        short_note: null,
        discreet_service_ids: [],
      },
    });
  });

  app.put('/v1/tenant/notification-settings', async (request, reply) => {
    const caller = deps
      ? roleCaller(request, deps.gatewayToken, ['owner', 'manager'], { requireTenant: true })
      : null;

    const parsed = TenantSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_settings', details: parsed.error.flatten() });
    }

    const reminders = parsed.data.reminders_minutes_before ?? parsed.data.reminders ?? [];
    const quietStart = parsed.data.quiet_hours?.start ?? parsed.data.quietStart ?? '21:00';
    const quietEnd = parsed.data.quiet_hours?.end ?? parsed.data.quietEnd ?? '08:00';
    const shortNote = parsed.data.short_note ?? parsed.data.shortNote ?? null;
    const discreetServiceIds = parsed.data.discreet_service_ids ?? parsed.data.discreetServiceIds ?? [];
    const ownerDailyDigest = parsed.data.owner_daily_digest ?? false;

    if (deps && caller?.tenantId) {
      const tdb = deps.spaces.tenant(caller.tenantId);
      const tidBin = uuidToBin(caller.tenantId);
      const values = {
        reminders: JSON.stringify(reminders),
        quiet_start: quietStart,
        quiet_end: quietEnd,
        short_note: shortNote,
        discreet_service_ids: JSON.stringify(discreetServiceIds),
        owner_daily_digest: ownerDailyDigest,
        updated_at: new Date(),
      };
      const existing = await tdb
        .selectFrom('notification_settings')
        .select('tenant_id')
        .where('tenant_id', '=', tidBin)
        .executeTakeFirst();
      if (existing) {
        await tdb.updateTable('notification_settings').set(values).where('tenant_id', '=', tidBin).execute();
      } else {
        await tdb.insertInto('notification_settings').values({ tenant_id: tidBin, ...values }).execute();
      }
    }

    return reply.code(200).send({
      updated: true,
      settings: {
        reminders_minutes_before: reminders,
        quiet_hours: { start: quietStart, end: quietEnd },
        short_note: shortNote,
        discreet_service_ids: discreetServiceIds,
        owner_daily_digest: ownerDailyDigest,
      },
    });
  });

  app.get('/v1/tenant/notification-usage', async (request, reply) => {
    const query = (request.query ?? {}) as { date?: string };
    if (!deps) {
      const tenantId = (request.headers['x-tenant-id'] as string | undefined) ?? 'default';
      const items = usageTracker.getTenantUsage(tenantId, query.date);
      return reply.code(200).send({ tenantId, items });
    }

    const caller = roleCaller(request, deps.gatewayToken, ['owner', 'manager'], { requireTenant: true });
    const tenantId = caller.tenantId!;
    const tdb = deps.spaces.tenant(tenantId);
    let q = tdb.selectFrom('notification_usage_daily').select(['day', 'channel', 'sent_count', 'cost_cents']);
    if (query.date && /^\d{4}-\d{2}-\d{2}$/.test(query.date)) {
      q = q.where('day', '=', query.date);
    }
    const rows = await q.orderBy('day', 'desc').orderBy('channel', 'asc').execute();
    return reply.code(200).send({
      tenantId,
      items: rows.map((r) => {
        const dayStr = r.day instanceof Date ? r.day.toISOString().slice(0, 10) : String(r.day).slice(0, 10);
        const sent = Number(r.sent_count);
        return {
          tenantId,
          date: dayStr,
          channel: r.channel,
          sent_count: sent,
          billable_count: sent,
          sent,
          billable: sent,
          cost_cents: Number(r.cost_cents),
        };
      }),
    });
  });
}

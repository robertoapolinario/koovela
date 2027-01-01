import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { fromJson } from '../db.ts';
import { DeviceStore } from '../devices/devices.ts';
import { DEFAULT_STAFF_PREFS, STAFF_PREFS_GROUP, type StaffNotificationPrefs } from '../events/staff-appointments.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { roleCaller } from './caller.ts';
import { parseWith } from './problem.ts';

const STAFF_ROLES = ['professional', 'owner', 'manager', 'receptionist'] as const;

const UpdateStaffPrefsSchema = z.object({
  new_booking_push: z.boolean().default(true),
  changes_push: z.boolean().default(true),
  attendance_push: z.boolean().default(true),
  security_alerts: z.boolean().optional(),
});

/** Tamanho da coluna `token_or_endpoint`. */
const StaffDeviceSchema = z.strictObject({ token: z.string().min(1).max(512) });

export interface ProNotificationRoutesDeps {
  readonly spaces: NotificationSpaces;
  readonly gatewayToken: string | undefined;
}

/**
 * Preferências da equipe (K05 / KD5) e central de avisos do painel (P28, REQ-NOT-050/051/043).
 * Tudo persistido em `koovela_platform` (`notification_preference` e `notification_inbox_item`)
 * para funcionar entre os processos `core` e `workers` sem estado em memória.
 */
export function registerProNotificationRoutes(app: FastifyInstance, deps: ProNotificationRoutesDeps): void {
  app.get('/v1/pro/notification-preferences', async (request, reply) => {
    const caller = roleCaller(request, deps.gatewayToken, STAFF_ROLES);
    const row = await deps.spaces.global
      .selectFrom('notification_preference')
      .select('channels')
      .where('consumer_id', '=', uuidToBin(caller.personId))
      .where('group', '=', STAFF_PREFS_GROUP)
      .executeTakeFirst();

    const stored = row ? fromJson<Partial<StaffNotificationPrefs>>(row.channels) : {};
    return reply.code(200).send({
      new_booking_push: stored.new_booking_push ?? DEFAULT_STAFF_PREFS.new_booking_push,
      changes_push: stored.changes_push ?? DEFAULT_STAFF_PREFS.changes_push,
      attendance_push: stored.attendance_push ?? DEFAULT_STAFF_PREFS.attendance_push,
      security_alerts: true,
    });
  });

  app.put('/v1/pro/notification-preferences', async (request, reply) => {
    const caller = roleCaller(request, deps.gatewayToken, STAFF_ROLES);
    const parsed = UpdateStaffPrefsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_preferences', details: parsed.error.flatten() });
    }

    // REQ-NOT-043: avisos de segurança nunca podem ser desligados.
    const next: StaffNotificationPrefs = {
      new_booking_push: parsed.data.new_booking_push,
      changes_push: parsed.data.changes_push,
      attendance_push: parsed.data.attendance_push,
      security_alerts: true,
    };

    const userBin = uuidToBin(caller.personId);
    const existing = await deps.spaces.global
      .selectFrom('notification_preference')
      .select('id')
      .where('consumer_id', '=', userBin)
      .where('group', '=', STAFF_PREFS_GROUP)
      .executeTakeFirst();

    if (existing) {
      await deps.spaces.global
        .updateTable('notification_preference')
        .set({ channels: JSON.stringify(next), updated_at: new Date() })
        .where('id', '=', existing.id)
        .execute();
    } else {
      await deps.spaces.global
        .insertInto('notification_preference')
        .values({
          id: uuidToBin(newId()),
          consumer_id: userBin,
          group: STAFF_PREFS_GROUP,
          channels: JSON.stringify(next),
        })
        .execute();
    }

    return reply.code(200).send(next);
  });

  // O aparelho é da pessoa, como as preferências: vale para todos os negócios em que ela trabalha.
  app.post('/v1/pro/devices', async (request, reply) => {
    const caller = roleCaller(request, deps.gatewayToken, STAFF_ROLES);
    const { token } = parseWith(StaffDeviceSchema, request.body, '/body');
    await new DeviceStore(deps.spaces.global).register(caller.personId, { channel: 'push', address: token });
    return reply.code(201).send({ registered: true });
  });

  app.get('/v1/tenant/notifications', async (request, reply) => {
    const caller = roleCaller(request, deps.gatewayToken, STAFF_ROLES, { requireTenant: true });
    const query = (request.query ?? {}) as { cursor?: string; limit?: string };
    const limit = Math.min(Math.max(Number(query.limit ?? 30) || 30, 1), 100);

    let q = deps.spaces.global
      .selectFrom('notification_inbox_item')
      .selectAll()
      .where('consumer_id', '=', uuidToBin(caller.personId))
      .where('tenant_id', '=', uuidToBin(caller.tenantId!));
    if (query.cursor && /^[0-9a-f-]{36}$/i.test(query.cursor)) {
      q = q.where('id', '<', uuidToBin(query.cursor));
    }

    const rows = await q.orderBy('id', 'desc').limit(limit + 1).execute();
    const page = rows.slice(0, limit);
    const last = page.at(-1);

    return reply.code(200).send({
      items: page.map((r) => ({
        notification_id: binToUuid(r.id),
        type_code: r.type_code,
        title: r.title,
        body: r.body,
        created_at: r.created_at.toISOString(),
        read_at: r.read_at?.toISOString() ?? null,
      })),
      next_cursor: rows.length > limit && last ? binToUuid(last.id) : null,
    });
  });

  // SSE em cima de `notification_inbox_item` (lê direto do MySQL entre `workers` e `core`).
  app.get('/v1/tenant/notifications/stream', async (request, reply) => {
    const caller = roleCaller(request, deps.gatewayToken, STAFF_ROLES, { requireTenant: true });
    const lastId = request.headers['last-event-id'];
    let q = deps.spaces.global
      .selectFrom('notification_inbox_item')
      .selectAll()
      .where('consumer_id', '=', uuidToBin(caller.personId))
      .where('tenant_id', '=', uuidToBin(caller.tenantId!));
    if (typeof lastId === 'string' && /^[0-9a-f-]{36}$/i.test(lastId)) {
      q = q.where('id', '>', uuidToBin(lastId));
    }

    const rows = await q.orderBy('id', 'asc').limit(30).execute();
    const chunks = rows.map((r) => {
      const id = binToUuid(r.id);
      const data = JSON.stringify({
        notification_id: id,
        type_code: r.type_code,
        title: r.title,
        body: r.body,
        created_at: r.created_at.toISOString(),
      });
      return `id: ${id}\nevent: notification\ndata: ${data}\n\n`;
    });

    return reply
      .header('content-type', 'text/event-stream')
      .header('cache-control', 'no-cache')
      .code(200)
      .send(`retry: 15000\n\n${chunks.length > 0 ? chunks.join('') : ': ok\n\n'}`);
  });
}

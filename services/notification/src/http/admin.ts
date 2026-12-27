import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { NotificationSpaces } from '../tenant-db.ts';
import { roleCaller } from './caller.ts';

const UpdateTemplateSchema = z.object({
  channel: z.enum(['push', 'sms', 'email', 'whatsapp', 'inbox']),
  locale: z.literal('pt-BR').default('pt-BR'),
  subject: z.string().optional(),
  body: z.string().min(1),
  variables: z.array(z.string()).default([]),
});

const UpdatePolicySchema = z.object({
  order: z.array(z.enum(['push', 'sms', 'email', 'whatsapp'])).min(1),
});

export interface AdminRoutesDeps {
  readonly spaces: NotificationSpaces;
  readonly gatewayToken: string | undefined;
}

export function registerAdminRoutes(app: FastifyInstance, deps: AdminRoutesDeps): void {
  app.put('/v1/admin/notification/templates/:code', async (request, reply) => {
    const caller = roleCaller(request, deps.gatewayToken, ['sre']);
    const { code } = request.params as { code: string };
    if (!code || code.length > 128) throw new AppError('notification.invalid_template', 400);

    const parsed = UpdateTemplateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_template', details: parsed.error.flatten() });
    }

    const version = await deps.spaces.global.transaction().execute(async (tx) => {
      const typeRow = await tx
        .selectFrom('notification_type')
        .select('code')
        .where('code', '=', code)
        .executeTakeFirst();
      if (!typeRow) throw new AppError('notification.template_type_not_found', 404);

      const maxRow = await tx
        .selectFrom('notification_template_version')
        .select(sql<number>`COALESCE(MAX(version), 0)`.as('max_version'))
        .where('code', '=', code)
        .where('channel', '=', parsed.data.channel)
        .where('locale', '=', parsed.data.locale)
        .executeTakeFirst();

      const nextVersion = Number(maxRow?.max_version ?? 0) + 1;
      await tx
        .insertInto('notification_template_version')
        .values({
          id: uuidToBin(newId()),
          code,
          channel: parsed.data.channel,
          locale: parsed.data.locale,
          version: nextVersion,
          subject: parsed.data.subject ?? null,
          body: parsed.data.body,
          variables: JSON.stringify(parsed.data.variables),
          created_by: caller.subjectId,
        })
        .execute();
      return nextVersion;
    });

    return reply.code(200).send({
      updated: true,
      version,
      template: { code, ...parsed.data },
    });
  });

  app.put('/v1/admin/notification/channel-policy', async (request, reply) => {
    const caller = roleCaller(request, deps.gatewayToken, ['sre']);
    const parsed = UpdatePolicySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_policy', details: parsed.error.flatten() });
    }

    const version = await deps.spaces.global.transaction().execute(async (tx) => {
      const maxRow = await tx
        .selectFrom('notification_channel_policy')
        .select(sql<number>`COALESCE(MAX(version), 0)`.as('max_version'))
        .executeTakeFirst();

      const nextVersion = Number(maxRow?.max_version ?? 0) + 1;
      await tx
        .updateTable('notification_channel_policy')
        .set({ active: false })
        .where('active', '=', true)
        .execute();

      await tx
        .insertInto('notification_channel_policy')
        .values({
          id: uuidToBin(newId()),
          version: nextVersion,
          order: JSON.stringify(parsed.data.order),
          active: true,
          created_by: caller.subjectId,
        })
        .execute();
      return nextVersion;
    });

    return reply.code(200).send({ updated: true, version, order: parsed.data.order });
  });
}

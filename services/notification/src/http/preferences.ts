import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import type { NotificationGroup } from '../../seeds/catalog.ts';
import type { DeviceStore } from '../devices/devices.ts';
import type { DbPreferencesStore } from '../preferences/db-preferences.ts';
import { CONSUMER_GROUPS, type PreferencesPort } from '../preferences/preferences.ts';
import { verifyUnsubscribeLink, verifyUnsubscribeToken } from '../preferences/unsubscribe.ts';
import { parseWith } from './problem.ts';

const GROUPS = ['essential', 'reminders', 'post_service', 'engagement', 'marketing', 'promotional'] as const satisfies readonly NotificationGroup[];
const ChannelsSchema = z.array(z.enum(['push', 'sms', 'email', 'whatsapp', 'browser', 'inbox'])).max(6);
const PutPreferencesSchema = z.strictObject({ groups: z.partialRecord(z.enum(GROUPS), ChannelsSchema) });

export interface PreferencesRoutesDeps {
  readonly preferences: DbPreferencesStore;
  readonly devices: DeviceStore;
  readonly caller: (req: FastifyRequest) => string;
  /** Segredo do link de descadastro; sem ele, nenhum link vale. */
  readonly unsubscribeSecret: () => string | undefined;
}

/** Preferências no endereço do contrato (`notification.openapi.yaml`), o mesmo que o gateway autoriza. */
export function registerNotificationPreferencesRoutes(app: FastifyInstance, deps: PreferencesRoutesDeps): void {
  app.get('/v1/consumer/notification-preferences', async (req) => {
    const consumerId = deps.caller(req);
    const [groups, destinations] = await Promise.all([deps.preferences.list(consumerId, CONSUMER_GROUPS), deps.devices.summary(consumerId)]);
    return { groups, destinations };
  });

  app.put('/v1/consumer/notification-preferences', async (req) => {
    const consumerId = deps.caller(req);
    const { groups } = parseWith(PutPreferencesSchema, req.body, '/body');
    if (groups.essential?.length === 0) throw new AppError('notification.essential_without_channel', 422);
    await deps.preferences.setMany(consumerId, groups);
    return { groups: await deps.preferences.list(consumerId, CONSUMER_GROUPS) };
  });

  app.post<{ Params: { signed: string } }>('/v1/unsubscribe/:signed', async (req) => {
    const secret = deps.unsubscribeSecret();
    const link = secret ? verifyUnsubscribeLink(req.params.signed, secret) : null;
    if (!link) throw new AppError('notification.unsubscribe_link_invalid', 404);
    await deps.preferences.unsubscribe(link.consumerId, link.group, link.channel);
    return { unsubscribed: true, group: link.group, channel: link.channel };
  });
}

const SetPreferencesSchema = z.object({
  group: z.enum(['essential', 'operational', 'engagement', 'marketing', 'promotional']),
  channels: z.array(z.enum(['push', 'sms', 'email', 'whatsapp', 'inbox'])),
});

/**
 * Endereços anteriores ao contrato, mantidos só pelo teste T038. O domínio não os registra: em produção
 * existe apenas `/v1/consumer/notification-preferences`.
 */
export function registerPreferencesRoutes(app: FastifyInstance, store: PreferencesPort, secret: string): void {
  app.get('/v1/consumer/preferences', async (request, reply) => {
    const consumerId = String(request.headers['x-consumer-id'] ?? 'anonymous');
    return reply.code(200).send({
      essential: await store.get(consumerId, 'essential'),
      engagement: await store.get(consumerId, 'engagement'),
    });
  });

  app.put('/v1/consumer/preferences', async (request, reply) => {
    const parsed = SetPreferencesSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_preferences' });
    const consumerId = String(request.headers['x-consumer-id'] ?? 'anonymous');
    const res = await store.set(consumerId, parsed.data.group, parsed.data.channels);
    if (!res.ok) return reply.code(400).send({ error: res.error });
    return reply.code(200).send({ updated: true });
  });

  app.post<{ Querystring: { token: string } }>('/v1/unsubscribe', async (request, reply) => {
    const verified = verifyUnsubscribeToken(request.query.token, secret);
    if (!verified) return reply.code(400).send({ error: 'invalid_unsubscribe_token' });
    return reply.code(200).send({ unsubscribed: true, group: verified.group });
  });
}

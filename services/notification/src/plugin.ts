import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import type { EmailSender } from '@koovela/platform-email';
import type { SmsProvider } from '@koovela/platform-sms';
import { FakePushProvider } from '@koovela/platform-push';
import { FakeWhatsAppProvider } from '@koovela/platform-whatsapp';
import { DeliveryRecorder } from './delivery/record.ts';
import { DeviceStore } from './devices/devices.ts';
import { NotificationDispatcher } from './dispatch/dispatch.ts';
import { registerAdminRoutes } from './http/admin.ts';
import { consumerCaller } from './http/caller.ts';
import { registerConsumerRoutes } from './http/consumer.ts';
import { registerInternalRoutes } from './http/internal.ts';
import { registerAppointmentLinkRoutes } from './http/manage-link.ts';
import { registerNotificationPreferencesRoutes } from './http/preferences.ts';
import { problemHandler } from './http/problem.ts';
import { registerTenantRoutes } from './http/tenant.ts';
import { registerWebhookRoutes } from './http/webhooks.ts';
import { InboxStore } from './inbox/inbox.ts';
import { DbManageLinkStore } from './manage-link/db-manage-link.ts';
import { DbPreferencesStore } from './preferences/db-preferences.ts';
import { sharedSpaces, type NotificationSpaces } from './tenant-db.ts';
import { gatewayTokenFromConfig, unsubscribeSecretFromConfig, webhookSecretFromConfig } from './wiring.ts';

export interface NotificationPluginOptions {
  /** Conexão do runtime; o domínio usa a própria porta (`spaces`), que também alcança os schemas de tenant. */
  readonly db?: Kysely<unknown> | undefined;
  readonly spaces?: NotificationSpaces | undefined;
  readonly gatewayToken?: string | undefined;
  readonly unsubscribeSecret?: string | undefined;
  readonly webhookSecret?: string | undefined;
}

export const notificationPlugin = fp(
  async (app: FastifyInstance, opts: NotificationPluginOptions) => {
    const spaces = opts.spaces ?? sharedSpaces();
    const caller = (req: Parameters<typeof consumerCaller>[0]) => consumerCaller(req, opts.gatewayToken ?? gatewayTokenFromConfig());
    const devices = new DeviceStore(spaces.global);

    await app.register(async (sub) => {
      problemHandler(sub);
      registerConsumerRoutes(sub, { devices, inbox: new InboxStore(spaces.global), caller });
      registerNotificationPreferencesRoutes(sub, {
        preferences: new DbPreferencesStore(spaces.global),
        devices,
        caller,
        unsubscribeSecret: () => opts.unsubscribeSecret ?? unsubscribeSecretFromConfig(),
      });
      registerAppointmentLinkRoutes(sub, new DbManageLinkStore(spaces));
    });

    // Envio, entregas, consumo e modelos ainda em memória: passam ao banco com o consumidor de eventos.
    const email: EmailSender = { name: 'fake', send: async () => ({ id: 'fake-email' }) };
    const sms: SmsProvider = { name: 'fake', send: async () => ({ provider: 'fake', providerMessageId: 'fake-sms' }) };
    registerInternalRoutes(app, new NotificationDispatcher({ email, sms, push: new FakePushProvider(), whatsapp: new FakeWhatsAppProvider(false) }));
    registerWebhookRoutes(app, new DeliveryRecorder(), opts.webhookSecret ?? webhookSecretFromConfig() ?? '');
    registerTenantRoutes(app);
    registerAdminRoutes(app);
  },
  { name: 'koovela-notification', fastify: '5.x' },
);

import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { DomainModule } from '@koovela/platform-runtime';
import type { EmailSender } from '@koovela/platform-email';
import type { SmsProvider } from '@koovela/platform-sms';
import { FakePushProvider } from '@koovela/platform-push';
import { FakeWhatsAppProvider } from '@koovela/platform-whatsapp';
import { NotificationDispatcher } from './dispatch/dispatch.ts';
import { DeliveryRecorder } from './delivery/record.ts';
import { registerWebhookRoutes } from './http/webhooks.ts';
import { registerInternalRoutes } from './http/internal.ts';
import { registerConsumerRoutes } from './http/consumer.ts';
import { registerTenantRoutes } from './http/tenant.ts';
import { registerManageLinkRoutes } from './http/manage-link.ts';
import { registerAdminRoutes } from './http/admin.ts';
import { registerPreferencesRoutes } from './http/preferences.ts';
import { ManageLinkStore } from './manage-link/manage-link.ts';
import { PreferencesStore } from './preferences/preferences.ts';

export const notificationPlugin = fp(async function notificationDomain(app: FastifyInstance) {
  const email: EmailSender = { name: 'fake', send: async () => ({ id: 'fake-email' }) };
  const sms: SmsProvider = { name: 'fake', send: async () => ({ provider: 'fake', providerMessageId: 'fake-sms' }) };
  const dispatcher = new NotificationDispatcher({
    email,
    sms,
    push: new FakePushProvider(),
    whatsapp: new FakeWhatsAppProvider(false),
  });
  const recorder = new DeliveryRecorder();
  const manageLinkStore = new ManageLinkStore();
  const preferencesStore = new PreferencesStore();
  const secret = process.env['SMS_WEBHOOK_SECRET'] ?? 'dev-webhook-secret';

  registerWebhookRoutes(app, recorder, secret);
  registerInternalRoutes(app, dispatcher);
  registerConsumerRoutes(app);
  registerTenantRoutes(app);
  registerManageLinkRoutes(app, manageLinkStore);
  registerAdminRoutes(app);
  registerPreferencesRoutes(app, preferencesStore, secret);
});

export const domainModule: DomainModule = {
  name: 'notification',
  database: 'koovela_platform',
  plugin: notificationPlugin,
  hasOutbox: false,
};

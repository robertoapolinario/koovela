import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { DomainModule } from '@koovela/platform-runtime';
import type { EmailSender } from '@koovela/platform-email';
import type { SmsProvider } from '@koovela/platform-sms';
import { FakePushProvider } from '@koovela/platform-push';
import { FakeWhatsAppProvider } from '@koovela/platform-whatsapp';
import { NotificationDispatcher } from './dispatch/dispatch.js';
import { DeliveryRecorder } from './delivery/record.js';
import { registerWebhookRoutes } from './http/webhooks.js';
import { registerInternalRoutes } from './http/internal.js';
import { registerConsumerRoutes } from './http/consumer.js';
import { registerTenantRoutes } from './http/tenant.js';
import { registerManageLinkRoutes } from './http/manage-link.js';
import { registerAdminRoutes } from './http/admin.js';
import { registerPreferencesRoutes } from './http/preferences.js';
import { ManageLinkStore } from './manage-link/manage-link.js';
import { PreferencesStore } from './preferences/preferences.js';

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

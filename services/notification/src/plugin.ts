import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { DeliveryRecorder } from './delivery/record.ts';
import { DeviceStore } from './devices/devices.ts';
import type { StaffTransport } from './dispatch/staff.ts';
import { registerAdminRoutes } from './http/admin.ts';
import { consumerCaller } from './http/caller.ts';
import { registerConsumerRoutes } from './http/consumer.ts';
import { registerInternalRoutes } from './http/internal.ts';
import { registerAppointmentLinkRoutes } from './http/manage-link.ts';
import { registerNotificationPreferencesRoutes } from './http/preferences.ts';
import { registerProNotificationRoutes } from './http/pro-notifications.ts';
import { problemHandler } from './http/problem.ts';
import { registerTenantRoutes } from './http/tenant.ts';
import { registerWebhookRoutes } from './http/webhooks.ts';
import { InboxStore } from './inbox/inbox.ts';
import type { NotificationPorts } from './clients/ports.ts';
import { DbManageLinkStore } from './manage-link/db-manage-link.ts';
import { describeAppointment } from './manage-link/describe.ts';
import { DbPreferencesStore } from './preferences/db-preferences.ts';
import { sharedSpaces, type NotificationSpaces } from './tenant-db.ts';
import { gatewayTokenFromConfig, portsFromConfig, unsubscribeSecretFromConfig, webhookSecretFromConfig } from './wiring.ts';

export interface NotificationPluginOptions {
  /** Conexão do runtime; o domínio usa a própria porta (`spaces`), que também alcança os schemas de tenant. */
  readonly db?: Kysely<unknown> | undefined;
  readonly spaces?: NotificationSpaces | undefined;
  readonly ports?: NotificationPorts | undefined;
  readonly gatewayToken?: string | undefined;
  readonly serviceToken?: string | undefined;
  readonly staffTransport?: StaffTransport | undefined;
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
      const resolvePorts = () => opts.ports ?? portsFromConfig();
      registerAppointmentLinkRoutes(sub, new DbManageLinkStore(spaces), describeAppointment(spaces, resolvePorts), resolvePorts);
      registerInternalRoutes(sub, { spaces, serviceToken: opts.serviceToken, staffTransport: opts.staffTransport });
      const gatewayToken = opts.gatewayToken ?? gatewayTokenFromConfig();
      registerTenantRoutes(sub, undefined, { spaces, gatewayToken });
      registerAdminRoutes(sub, { spaces, gatewayToken });
      registerProNotificationRoutes(sub, { spaces, gatewayToken });
    });

    // Entregas e consumo ainda em memória (pendências da spec 011).
    registerWebhookRoutes(app, new DeliveryRecorder(), opts.webhookSecret ?? webhookSecretFromConfig() ?? '', spaces);
  },
  { name: 'koovela-notification', fastify: '5.x' },
);

import Fastify from 'fastify';
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ROLES_HEADER, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { actorHeaders, GW_TOKEN, startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { notificationPlugin } from '../plugin.ts';

let env: NotificationEnv;
const WEBHOOK_SECRET = 'w'.repeat(32);

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

describe('notification — G22 limites, uso diário real e webhooks persistidos (011 T047–T051)', () => {
  it('GET/PUT /v1/admin/notification/limits exige sre e persiste em notification_limit', async () => {
    const spaces = env.openSpaces();
    const app = Fastify({ logger: false });
    await app.register(notificationPlugin, { spaces, gatewayToken: GW_TOKEN, webhookSecret: WEBHOOK_SECRET });

    try {
      expect((await app.inject({ method: 'PUT', url: '/v1/admin/notification/limits', payload: { daily_sms_max: 200, failover_threshold_pct: 15 } })).statusCode).toBe(401);
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: '/v1/admin/notification/limits',
            headers: { ...actorHeaders('staff', newId()), [ROLES_HEADER]: 'owner' },
            payload: { daily_sms_max: 200, failover_threshold_pct: 15 },
          })
        ).statusCode,
      ).toBe(403);

      const sreHeaders = { ...actorHeaders('platform_admin', newId()), [ROLES_HEADER]: 'sre' };
      const putRes = await app.inject({
        method: 'PUT',
        url: '/v1/admin/notification/limits',
        headers: sreHeaders,
        payload: { daily_sms_max: 250, failover_threshold_pct: 12 },
      });
      expect(putRes.statusCode).toBe(200);
      expect(putRes.json()).toEqual({ updated: true, daily_sms_max: 250, failover_threshold_pct: 12 });

      const getRes = await app.inject({
        method: 'GET',
        url: '/v1/admin/notification/limits',
        headers: sreHeaders,
      });
      expect(getRes.statusCode).toBe(200);
      expect(getRes.json()).toEqual({ daily_sms_max: 250, failover_threshold_pct: 12 });
    } finally {
      await app.close();
    }
  });

  it('GET /v1/tenant/notification-usage lê notification_usage_daily e valida quem chama', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const app = Fastify({ logger: false });
    await app.register(notificationPlugin, { spaces, gatewayToken: GW_TOKEN, webhookSecret: WEBHOOK_SECRET });

    try {
      await spaces.tenant(tenantId)
        .insertInto('notification_usage_daily')
        .values({ day: '2026-12-28', channel: 'sms', sent_count: 7, cost_cents: 140 })
        .execute();

      // Sem auth (mesmo com x-tenant-id no cabeçalho) -> 401
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/v1/tenant/notification-usage?date=2026-12-28',
            headers: { 'x-tenant-id': tenantId },
          })
        ).statusCode,
      ).toBe(401);

      // Owner lê os dados reais do próprio tenant
      const ok = await app.inject({
        method: 'GET',
        url: '/v1/tenant/notification-usage?date=2026-12-28',
        headers: { ...actorHeaders('staff', newId()), [TENANT_HEADER]: tenantId, [ROLES_HEADER]: 'owner' },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({
        tenantId,
        items: [{ tenantId, date: '2026-12-28', channel: 'sms', sent_count: 7, billable_count: 7, sent: 7, billable: 7, cost_cents: 140 }],
      });
    } finally {
      await app.close();
    }
  });

  it('webhook assinado persiste estado em notification_delivery e suspende destino em bounce/DeviceNotRegistered', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const messageId = newId();
    const deliveryId = newId();
    const providerRef = `prov_${newId()}`;
    const token = `ExponentPushToken[${newId()}]`;

    await spaces.global
      .insertInto('notification_destination')
      .values({
        id: uuidToBin(newId()),
        consumer_id: uuidToBin(newId()),
        channel: 'push',
        token_or_endpoint: token,
        metadata: JSON.stringify({}),
      })
      .execute();

    await spaces.tenant(tenantId)
      .insertInto('notification_message')
      .values({
        id: uuidToBin(messageId),
        idempotency_key: `msg-${newId()}`,
        type_code: 'appointment_confirmed',
        recipient_id: uuidToBin(newId()),
        state: 'sending',
      })
      .execute();

    await spaces.tenant(tenantId)
      .insertInto('notification_delivery')
      .values({
        id: uuidToBin(deliveryId),
        message_id: uuidToBin(messageId),
        channel: 'push',
        provider: 'expo',
        provider_ref: providerRef,
        state: 'sent',
      })
      .execute();

    const app = Fastify({ logger: false });
    await app.register(notificationPlugin, { spaces, gatewayToken: GW_TOKEN, webhookSecret: WEBHOOK_SECRET });

    try {
      const payload = {
        providerRef,
        status: 'bounced',
        token,
        failureReason: 'DeviceNotRegistered',
        tenant_id: tenantId,
      };
      const sig = createHmac('sha256', WEBHOOK_SECRET).update(JSON.stringify(payload)).digest('hex');

      const res = await app.inject({
        method: 'POST',
        url: '/v1/webhooks/notification/expo',
        headers: { 'x-koovela-webhook-secret': sig },
        payload,
      });
      expect(res.statusCode).toBe(202);

      const dest = await spaces.global
        .selectFrom('notification_destination')
        .select(['state', 'suspend_reason'])
        .where('token_or_endpoint', '=', token)
        .executeTakeFirst();
      expect(dest).toEqual({ state: 'suspended', suspend_reason: 'DeviceNotRegistered' });

      const del = await spaces.tenant(tenantId)
        .selectFrom('notification_delivery')
        .select(['state', 'failure_reason'])
        .where('id', '=', uuidToBin(deliveryId))
        .executeTakeFirst();
      expect(del).toEqual({ state: 'bounced', failure_reason: 'DeviceNotRegistered' });
    } finally {
      await app.close();
    }
  });
});

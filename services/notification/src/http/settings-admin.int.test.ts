import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { actorHeaders, GW_TOKEN, startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { notificationPlugin } from '../plugin.ts';
import { loadSettings } from '../settings.ts';

let env: NotificationEnv;

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

async function buildApp() {
  const spaces = env.openSpaces();
  const app = Fastify({ logger: false });
  await app.register(notificationPlugin, { spaces, gatewayToken: GW_TOKEN });
  return { app, spaces };
}

describe('notification — persistência, papéis e caminhos de settings e admin (011)', () => {
  it('PUT /v1/tenant/notification-settings exige auth/papel e persiste em notification_settings', async () => {
    const tenantId = await env.provision();
    const { app, spaces } = await buildApp();
    const serviceId = newId();

    try {
      // Sem autenticação -> 401
      const unauth = await app.inject({
        method: 'PUT',
        url: '/v1/tenant/notification-settings',
        payload: { reminders_minutes_before: [1440, 120] },
      });
      expect(unauth.statusCode).toBe(401);

      // Consumidor -> 403
      const forbidden = await app.inject({
        method: 'PUT',
        url: '/v1/tenant/notification-settings',
        headers: { ...actorHeaders('consumer', newId()), [TENANT_HEADER]: tenantId },
        payload: { reminders_minutes_before: [1440, 120] },
      });
      expect(forbidden.statusCode).toBe(403);

      // Owner grava usando formato do contrato OpenAPI
      const ok = await app.inject({
        method: 'PUT',
        url: '/v1/tenant/notification-settings',
        headers: {
          ...actorHeaders('staff', newId()),
          [TENANT_HEADER]: tenantId,
          [ROLES_HEADER]: 'owner',
        },
        payload: {
          reminders_minutes_before: [1440, 180],
          quiet_hours: { start: '22:00', end: '07:00' },
          short_note: 'Chegar 10 min antes',
          discreet_service_ids: [serviceId],
        },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ updated: true });

      const persisted = await loadSettings(spaces.tenant(tenantId));
      expect(persisted.reminders.remindersMinutes).toEqual([1440, 180]);
      expect(persisted.reminders.quietStartHour).toBe(22);
      expect(persisted.reminders.quietEndHour).toBe(7);
      expect(persisted.shortNote).toBe('Chegar 10 min antes');
      expect(persisted.discreetServiceIds).toEqual([serviceId]);
    } finally {
      await app.close();
    }
  });

  it('PUT /v1/admin/notification/templates/:code e /channel-policy exigem sre, persistem versões e alinham ao contrato', async () => {
    const { app, spaces } = await buildApp();
    const typeCode = `test.tpl.${newId().slice(0, 8)}`;

    try {
      await spaces.global
        .insertInto('notification_type')
        .values({
          code: typeCode,
          group: 'transactional',
          recipients: JSON.stringify(['consumer']),
          urgent: false,
          allowed_channels: JSON.stringify(['push', 'email']),
          active: true,
        })
        .execute();

      // Rotas antigas fora do contrato não existem mais
      expect(
        (await app.inject({ method: 'PUT', url: '/v1/admin/notification/templates', payload: {} })).statusCode,
      ).toBe(404);
      expect(
        (await app.inject({ method: 'PUT', url: '/v1/admin/notification/policy', payload: {} })).statusCode,
      ).toBe(404);

      // Sem auth -> 401
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: `/v1/admin/notification/templates/${typeCode}`,
            payload: { channel: 'email', locale: 'pt-BR', body: 'Olá {{name}}' },
          })
        ).statusCode,
      ).toBe(401);

      // Owner não tem papel sre -> 403
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: `/v1/admin/notification/templates/${typeCode}`,
            headers: { ...actorHeaders('staff', newId()), [ROLES_HEADER]: 'owner' },
            payload: { channel: 'email', locale: 'pt-BR', body: 'Olá {{name}}' },
          })
        ).statusCode,
      ).toBe(403);

      // SRE cria v1 e v2 do modelo
      const sreHeaders = { ...actorHeaders('platform_admin', newId()), [ROLES_HEADER]: 'sre' };
      const v1 = await app.inject({
        method: 'PUT',
        url: `/v1/admin/notification/templates/${typeCode}`,
        headers: sreHeaders,
        payload: { channel: 'email', locale: 'pt-BR', subject: 'Aviso', body: 'V1 {{name}}', variables: ['name'] },
      });
      expect(v1.statusCode).toBe(200);
      expect(v1.json()).toMatchObject({ updated: true, version: 1 });

      const v2 = await app.inject({
        method: 'PUT',
        url: `/v1/admin/notification/templates/${typeCode}`,
        headers: sreHeaders,
        payload: { channel: 'email', locale: 'pt-BR', subject: 'Aviso 2', body: 'V2 {{name}}', variables: ['name'] },
      });
      expect(v2.statusCode).toBe(200);
      expect(v2.json()).toMatchObject({ updated: true, version: 2 });

      const tplRows = await spaces.global
        .selectFrom('notification_template_version')
        .select(['version', 'body'])
        .where('code', '=', typeCode)
        .orderBy('version', 'asc')
        .execute();
      expect(tplRows).toHaveLength(2);
      expect(tplRows[0]?.version).toBe(1);
      expect(tplRows[1]?.version).toBe(2);
      expect(tplRows[1]?.body).toBe('V2 {{name}}');

      // SRE com código inexistente -> 404
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: '/v1/admin/notification/templates/does.not.exist',
            headers: sreHeaders,
            payload: { channel: 'email', locale: 'pt-BR', body: 'X' },
          })
        ).statusCode,
      ).toBe(404);

      // Política de canais: owner -> 403
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: '/v1/admin/notification/channel-policy',
            headers: { ...actorHeaders('staff', newId()), [ROLES_HEADER]: 'owner' },
            payload: { order: ['push', 'email'] },
          })
        ).statusCode,
      ).toBe(403);

      // Política de canais: SRE persiste v1 e depois v2 desativando v1
      const p1 = await app.inject({
        method: 'PUT',
        url: '/v1/admin/notification/channel-policy',
        headers: sreHeaders,
        payload: { order: ['push', 'email'] },
      });
      expect(p1.statusCode).toBe(200);
      expect(p1.json()).toMatchObject({ updated: true, order: ['push', 'email'] });
      const v1Num = (p1.json() as { version: number }).version;

      const p2 = await app.inject({
        method: 'PUT',
        url: '/v1/admin/notification/channel-policy',
        headers: sreHeaders,
        payload: { order: ['email', 'push', 'sms'] },
      });
      expect(p2.statusCode).toBe(200);
      expect(p2.json()).toMatchObject({ updated: true, version: v1Num + 1, order: ['email', 'push', 'sms'] });

      const policies = await spaces.global
        .selectFrom('notification_channel_policy')
        .select(['version', 'active', 'order'])
        .where('version', 'in', [v1Num, v1Num + 1])
        .orderBy('version', 'asc')
        .execute();
      expect(policies).toHaveLength(2);
      expect(Boolean(Number(policies[0]?.active))).toBe(false);
      expect(Boolean(Number(policies[1]?.active))).toBe(true);
    } finally {
      await app.close();
    }
  });
});

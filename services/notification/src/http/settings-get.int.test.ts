import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { actorHeaders, GW_TOKEN, startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { notificationPlugin } from '../plugin.ts';

let env: NotificationEnv;

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

describe('notification — GET/PUT /v1/tenant/notification-settings (P26b, 011 item 7)', () => {
  it('retorna padrões antes de salvar, exige papel/tenant e persiste com isolamento por tenant', async () => {
    const tenantA = await env.provision();
    const tenantB = await env.provision();
    const discreetId = newId();
    const spaces = env.openSpaces();

    const app = Fastify({ logger: false });
    await app.register(notificationPlugin, { spaces, gatewayToken: GW_TOKEN });
    await app.ready();

    const headersA = {
      ...actorHeaders('staff', newId()),
      [TENANT_HEADER]: tenantA,
      [ROLES_HEADER]: 'owner',
    };
    const headersB = {
      ...actorHeaders('staff', newId()),
      [TENANT_HEADER]: tenantB,
      [ROLES_HEADER]: 'manager',
    };

    try {
      // Sem auth -> 401
      const unauth = await app.inject({ method: 'GET', url: '/v1/tenant/notification-settings' });
      expect(unauth.statusCode).toBe(401);

      // Papel insuficiente -> 403
      const forbidden = await app.inject({
        method: 'GET',
        url: '/v1/tenant/notification-settings',
        headers: {
          ...actorHeaders('staff', newId()),
          [TENANT_HEADER]: tenantA,
          [ROLES_HEADER]: 'professional',
        },
      });
      expect(forbidden.statusCode).toBe(403);

      // Tenant A sem registro -> padrões
      const initialA = await app.inject({
        method: 'GET',
        url: '/v1/tenant/notification-settings',
        headers: headersA,
      });
      expect(initialA.statusCode).toBe(200);
      expect(initialA.json()).toEqual({
        settings: {
          reminders_minutes_before: [1440, 120],
          quiet_hours: { start: '21:00', end: '08:00' },
          short_note: null,
          discreet_service_ids: [],
        },
      });

      // Salva no Tenant A
      const putA = await app.inject({
        method: 'PUT',
        url: '/v1/tenant/notification-settings',
        headers: headersA,
        payload: {
          reminders_minutes_before: [2880, 1440, 60],
          quiet_hours: { start: '22:00', end: '07:30' },
          short_note: 'Chegue 10 minutos antes.',
          discreet_service_ids: [discreetId],
        },
      });
      expect(putA.statusCode).toBe(200);

      // Tenant A lê os valores persistidos
      const afterA = await app.inject({
        method: 'GET',
        url: '/v1/tenant/notification-settings',
        headers: headersA,
      });
      expect(afterA.statusCode).toBe(200);
      expect(afterA.json()).toEqual({
        settings: {
          reminders_minutes_before: [2880, 1440, 60],
          quiet_hours: { start: '22:00', end: '07:30' },
          short_note: 'Chegue 10 minutos antes.',
          discreet_service_ids: [discreetId],
        },
      });

      // Tenant B continua vendo padrões (isolamento de tenant)
      const afterB = await app.inject({
        method: 'GET',
        url: '/v1/tenant/notification-settings',
        headers: headersB,
      });
      expect(afterB.statusCode).toBe(200);
      expect(afterB.json().settings.short_note).toBeNull();
      expect(afterB.json().settings.reminders_minutes_before).toEqual([1440, 120]);
    } finally {
      await app.close();
    }
  });
});

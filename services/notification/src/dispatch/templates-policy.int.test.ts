import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ROLES_HEADER } from '@koovela/platform-tenancy';
import { actorHeaders, GW_TOKEN, startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { queueMessage } from '../messages/messages.ts';
import { notificationPlugin } from '../plugin.ts';
import { deliverMessage, type DeliverDeps } from './deliver.ts';

let env: NotificationEnv;

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

describe('notification — modelos e política de canais vigentes (011 T036/T037, G20/G21)', () => {
  it('usa padrão sem override; publicar pela G20 muda o texto e publicar pela G21 muda a ordem dos canais', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const consumerId = newId();
    const businessId = newId();
    const branchId = newId();
    const sentEmail = vi.fn(async () => ({ id: 'em-1' }));
    const sentSms = vi.fn(async () => ({ provider: 'sms-t', providerMessageId: 's-1' }));

    const app = Fastify({ logger: false });
    await app.register(notificationPlugin, { spaces, gatewayToken: GW_TOKEN });

    const deps: DeliverDeps = {
      spaces,
      ports: {
        contact: async () => ({ name: 'Bia Lima', phone: '+5511931110001', email: 'bia@ex.test', pre_registered: false }),
        businesses: async () => [
          {
            business_id: businessId,
            name: 'Studio Bela',
            health_restrictions: false,
            branches: [{ branch_id: branchId, name: 'Matriz', timezone: 'America/Sao_Paulo' }],
          },
        ],
        itemName: async () => 'Corte',
        appointmentState: async () => 'CONFIRMADO',
      },
      senders: {
        email: { name: 'email-t', send: sentEmail },
        sms: { name: 'sms-t', send: sentSms },
      },
      links: { manage: 'https://a.test/m', series: 'https://a.test/s' },
    };

    try {
      // Sem override: usa modelo padrão e ordem padrão (sms antes de email)
      const tdb = spaces.tenant(tenantId);
      const m1 = await queueMessage(tdb, {
        key: `k1-${newId()}`,
        typeCode: 'appointment_confirmed',
        consumerId,
      });
      expect(await deliverMessage(deps, tenantId, m1!)).toBe('sent');
      expect(sentSms).toHaveBeenCalledTimes(1);
      expect(sentEmail).toHaveBeenCalledTimes(0);

      // Garante o tipo no catálogo global e publica nova política via G21 (email antes de sms)
      await spaces.global
        .insertInto('notification_type')
        .ignore()
        .values({
          code: 'appointment_confirmed',
          group: 'essential',
          recipients: JSON.stringify(['consumer']),
          urgent: false,
          allowed_channels: JSON.stringify(['push', 'sms', 'email', 'inbox']),
          active: true,
        })
        .execute();

      const sreHeaders = { ...actorHeaders('platform_admin', newId()), [ROLES_HEADER]: 'sre' };

      const policyRes = await app.inject({
        method: 'PUT',
        url: '/v1/admin/notification/channel-policy',
        headers: sreHeaders,
        payload: { order: ['email', 'sms', 'push'] },
      });
      expect(policyRes.statusCode).toBe(200);

      // Publica novo modelo via G20 para email
      const tplRes = await app.inject({
        method: 'PUT',
        url: '/v1/admin/notification/templates/appointment_confirmed',
        headers: sreHeaders,
        payload: {
          channel: 'email',
          locale: 'pt-BR',
          subject: 'Novo assunto G20 — {business}',
          body: 'Olá {name}, seu horário em {business} foi confirmado (vG20).',
          variables: ['name', 'business'],
        },
      });
      expect(tplRes.statusCode).toBe(200);

      // Próximo aviso sai por email (G21) com o texto publicado pela G20
      const m2 = await queueMessage(tdb, {
        key: `k2-${newId()}`,
        typeCode: 'appointment_confirmed',
        consumerId,
      });
      expect(await deliverMessage(deps, tenantId, m2!)).toBe('sent');
      expect(sentSms).toHaveBeenCalledTimes(1);
      expect(sentEmail).toHaveBeenCalledTimes(1);
      expect(sentEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'bia@ex.test',
          subject: 'Novo assunto G20 — Studio Bela',
          text: expect.stringContaining('(vG20)'),
        }),
      );
    } finally {
      await app.close();
    }
  });
});

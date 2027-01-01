import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { FakePushProvider } from '@koovela/platform-push';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { PERSON_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { actorHeaders, GW_TOKEN, startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { DeviceStore } from '../devices/devices.ts';
import type { DeliverDeps } from '../dispatch/deliver-types.ts';
import { notificationPlugin } from '../plugin.ts';
import { staffAppointmentsConsumer } from './staff-appointments.ts';

/** O aparelho registrado pelo Koovela Pro recebe o aviso da agenda (T043, REQ-NOT-050/051). */
let env: NotificationEnv;
beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

it('do registro no app ao push: todos os aparelhos recebem, o recusado sai e a falha de um não cala os outros', async () => {
  const tenantId = await env.provision();
  const spaces = env.openSpaces();
  const [ana, bruno] = [newId(), newId()];
  const app = Fastify({ logger: false });
  await app.register(notificationPlugin, { spaces, gatewayToken: GW_TOKEN });
  const headers = (person: string) => ({ ...actorHeaders('staff', newId()), [PERSON_HEADER]: person, [TENANT_HEADER]: tenantId, [ROLES_HEADER]: 'professional' });
  const register = (person: string, token: string) => app.inject({ method: 'POST', url: '/v1/pro/devices', headers: headers(person), payload: { token } });

  expect((await app.inject({ method: 'POST', url: '/v1/pro/devices', payload: { token: 'x' } })).statusCode).toBe(401);
  expect((await register(ana, '')).statusCode).toBe(400);
  for (const token of ['ana-recusado', 'ana-celular', 'ana-tablet']) expect((await register(ana, token)).statusCode).toBe(201);
  expect((await register(bruno, 'bruno-celular')).statusCode).toBe(201);

  const push = new FakePushProvider();
  push.markInvalid('ana-recusado');
  const send = push.send.bind(push);
  push.send = async (input) => {
    if (input.token === 'ana-celular') throw Object.assign(new Error('fora do ar'), { code: 'push_unavailable' });
    return send(input);
  };
  const deps: DeliverDeps = {
    spaces,
    ports: {} as never,
    staff: { recipients: async () => [ana, bruno].map((person_id) => ({ person_id, role: 'professional' as const, name: 'P', email: 'p@ex.test' })) },
    senders: { push },
    links: { manage: 'https://a.test', series: 'https://a.test/s' },
  };
  const event = createEnvelope({
    event_type: 'scheduling.appointment.confirmed.v1',
    tenant_id: tenantId,
    actor: { id: newId(), type: 'user' },
    correlation_id: newId(),
    data: { appointment_id: newId(), business_id: newId(), branch_id: newId(), professional_id: newId(), start_at: new Date().toISOString(), timezone: 'America/Sao_Paulo' },
  });
  await staffAppointmentsConsumer(() => deps).handle(null as never, event);

  expect(push.sent.map((s) => s.token).sort()).toEqual(['ana-recusado', 'ana-tablet', 'bruno-celular']);
  expect((await new DeviceStore(spaces.global).listActive(ana)).map((d) => d.address).sort()).toEqual(['ana-celular', 'ana-tablet']);
  const inbox = await app.inject({ method: 'GET', url: '/v1/tenant/notifications', headers: headers(bruno) });
  expect(inbox.json().items).toHaveLength(1);
  await app.close();
});

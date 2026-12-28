import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { PERSON_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { actorHeaders, GW_TOKEN, startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import type { DeliverDeps } from '../dispatch/deliver-types.ts';
import { staffAppointmentsConsumer } from '../events/staff-appointments.ts';
import { notificationPlugin } from '../plugin.ts';

// O aviso é gravado para a PESSOA; a sessão da equipe é de uma CONTA. A tela lê pela pessoa que o gateway informa.
let env: NotificationEnv;
beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

it('quem tem conta e pessoa diferentes vê os avisos dela, e a preferência salva vale no envio', async () => {
  const tenantId = await env.provision();
  const spaces = env.openSpaces();
  const app = Fastify();
  await app.register(notificationPlugin, { spaces, gatewayToken: GW_TOKEN });
  const member = { account: newId(), person: newId() };
  const headers = { ...actorHeaders('staff', member.account), [PERSON_HEADER]: member.person, [TENANT_HEADER]: tenantId, [ROLES_HEADER]: 'professional' };
  const send = vi.fn(async () => ({ ticketId: 't', status: 'ok' as const }));
  const deps: DeliverDeps = {
    spaces,
    ports: {} as never,
    staff: { recipients: async () => [{ person_id: member.person, role: 'professional', name: 'Ana', email: 'ana@ex.test' }] },
    senders: { push: { send, getReceipts: async () => ({}) } },
    links: { manage: 'https://a.test', series: 'https://a.test/s' },
  };
  const { uuidToBin } = await import('@koovela/platform-tenancy');
  await spaces.global
    .insertInto('notification_destination')
    .values({ id: uuidToBin(newId()), consumer_id: uuidToBin(member.person), channel: 'push', token_or_endpoint: 'ExponentPushToken[ana]', metadata: JSON.stringify({ platform: 'ios' }) })
    .execute();
  const confirmed = () =>
    staffAppointmentsConsumer(() => deps).handle(
      null as never,
      createEnvelope({
        event_type: 'scheduling.appointment.confirmed.v1',
        tenant_id: tenantId,
        actor: { id: newId(), type: 'user' },
        correlation_id: newId(),
        data: { appointment_id: newId(), business_id: newId(), branch_id: newId(), consumer_id: newId(), professional_id: newId(), item_kind: 'service', item_id: newId(), to_state: 'CONFIRMADO', start_at: '2026-12-29T14:00:00.000Z', timezone: 'America/Sao_Paulo' },
      }),
    );
  const inbox = async (h: Record<string, string>) => ((await app.inject({ url: '/v1/tenant/notifications', headers: h })).json() as { items: { type_code: string }[] }).items;

  await confirmed();
  expect(send).toHaveBeenCalledTimes(1);
  expect(await inbox(headers)).toMatchObject([{ type_code: 'appointment.created' }]);
  expect((await app.inject({ url: '/v1/tenant/notifications/stream', headers })).body).toContain('event: notification');
  // Outra pessoa, e o cabeçalho sem a credencial do gateway, não veem nada.
  expect(await inbox({ ...headers, [PERSON_HEADER]: newId() })).toEqual([]);
  expect((await app.inject({ url: '/v1/tenant/notifications', headers: { [PERSON_HEADER]: member.person, [TENANT_HEADER]: tenantId, [ROLES_HEADER]: 'professional' } })).statusCode).toBe(401);

  const prefs = { new_booking_push: false, changes_push: true, attendance_push: true, security_alerts: true };
  expect((await app.inject({ method: 'PUT', url: '/v1/pro/notification-preferences', headers, payload: prefs })).statusCode).toBe(200);
  expect((await app.inject({ url: '/v1/pro/notification-preferences', headers })).json()).toEqual(prefs);
  await confirmed();
  expect(send).toHaveBeenCalledTimes(1);
  await app.close();
});

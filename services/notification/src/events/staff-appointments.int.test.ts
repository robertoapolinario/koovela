import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { actorHeaders, GW_TOKEN, startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import type { DeliverDeps } from '../dispatch/deliver-types.ts';
import { domainModule } from '../index.ts';
import { notificationPlugin } from '../plugin.ts';
import { staffAppointmentsConsumer, staffAppointmentsTopology } from './staff-appointments.ts';

let env: NotificationEnv;

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

describe('notification — avisos à equipe em tempo real (011 REQ-NOT-050/051, T042–T045)', () => {
  it('registra notification.staff.appointments fora dos testes em domainModule.consumers', () => {
    const consumer = (domainModule.consumers ?? []).find((c) => c.topology.queue === staffAppointmentsTopology.queue);
    expect(consumer).toBeDefined();
    expect(consumer?.topology.exchange).toBe('scheduling.events');
    expect(consumer?.topology.bindings).toEqual(
      expect.arrayContaining([
        'scheduling.appointment.confirmed.v1',
        'scheduling.appointment.rescheduled.v1',
        'scheduling.appointment.cancelled_by_consumer.v1',
        'scheduling.appointment.cancelled_by_business.v1',
        'scheduling.appointment.professional_changed.v1',
      ]),
    );
    expect(consumer?.topology.dlq).toBe('notification.staff.appointments.dlq');
  });

  it('falha explicitamente quando d.staff não está configurado (sem retorno silencioso)', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const deps: DeliverDeps = {
      spaces,
      ports: {} as never,
      senders: {},
      links: { manage: 'https://a.test', series: 'https://a.test/s' },
    };
    const ev = createEnvelope({
      event_type: 'scheduling.appointment.confirmed.v1',
      tenant_id: tenantId,
      occurred_at: new Date('2026-12-28T12:00:00.000Z'),
      actor: { id: 'consumer-1', type: 'user' },
      correlation_id: newId(),
      data: {
        appointment_id: newId(),
        business_id: newId(),
        branch_id: newId(),
        consumer_id: newId(),
        professional_id: newId(),
        item_kind: 'service',
        item_id: newId(),
        to_state: 'CONFIRMADO',
        start_at: '2026-12-29T14:00:00.000Z',
        timezone: 'America/Sao_Paulo',
      },
    });
    const consumer = staffAppointmentsConsumer(() => deps);
    await expect(consumer.handle(null as never, ev)).rejects.toThrow(/equipe/i);
  });

  it('falha explicitamente quando há destino push ativo mas deps.senders.push não está configurado', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const personId = newId();
    const { uuidToBin } = await import('@koovela/platform-tenancy');
    await spaces.global
      .insertInto('notification_destination')
      .values({
        id: uuidToBin(newId()),
        consumer_id: uuidToBin(personId),
        channel: 'push',
        token_or_endpoint: 'ExponentPushToken[no-sender]',
        metadata: JSON.stringify({ platform: 'ios' }),
      })
      .execute();

    const deps: DeliverDeps = {
      spaces,
      ports: {} as never,
      staff: {
        recipients: async () => [{ person_id: personId, role: 'manager', name: 'Rec', email: 'rec@ex.test' }],
      },
      senders: {},
      links: { manage: 'https://a.test', series: 'https://a.test/s' },
    };
    const ev = createEnvelope({
      event_type: 'scheduling.appointment.confirmed.v1',
      tenant_id: tenantId,
      occurred_at: new Date('2026-12-28T12:00:00.000Z'),
      actor: { id: 'consumer-1', type: 'user' },
      correlation_id: newId(),
      data: {
        appointment_id: newId(),
        business_id: newId(),
        branch_id: newId(),
        consumer_id: newId(),
        professional_id: newId(),
        item_kind: 'service',
        item_id: newId(),
        to_state: 'CONFIRMADO',
        start_at: '2026-12-29T14:00:00.000Z',
        timezone: 'America/Sao_Paulo',
      },
    });
    const consumer = staffAppointmentsConsumer(() => deps);
    await expect(consumer.handle(null as never, ev)).rejects.toThrow(/push/i);
  });

  it('evento real despacha push + persiste central P28, respeita preferências K05/KD5, força security_alerts e é idempotente', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const branchId = newId();
    const proId = newId();
    const proPersonId = newId();
    const receptionPersonId = newId();
    const apptId = newId();
    const sendPush = vi.fn(async () => ({ ticketId: 't-1', status: 'ok' as const }));

    const app = Fastify({ logger: false });
    await app.register(notificationPlugin, { spaces, gatewayToken: GW_TOKEN });

    try {
      // Cadastra destino push ativo para o profissional e para a recepção
      const { uuidToBin } = await import('@koovela/platform-tenancy');
      for (const [personId, token] of [
        [proPersonId, 'ExponentPushToken[pro]'],
        [receptionPersonId, 'ExponentPushToken[rec]'],
      ] as const) {
        await spaces.global
          .insertInto('notification_destination')
          .values({
            id: uuidToBin(newId()),
            consumer_id: uuidToBin(personId),
            channel: 'push',
            token_or_endpoint: token,
            metadata: JSON.stringify({ platform: 'ios' }),
          })
          .execute();
      }

      // Profissional desliga aviso de novo agendamento (K05/KD5) e tenta desligar security_alerts
      const prefRes = await app.inject({
        method: 'PUT',
        url: '/v1/pro/notification-preferences',
        headers: { ...actorHeaders('staff', proPersonId), [ROLES_HEADER]: 'professional' },
        payload: {
          new_booking_push: false,
          changes_push: true,
          attendance_push: true,
          security_alerts: false,
        },
      });
      expect(prefRes.statusCode).toBe(200);
      expect(prefRes.json()).toMatchObject({
        new_booking_push: false,
        changes_push: true,
        attendance_push: true,
        security_alerts: true,
      });

      const deps: DeliverDeps = {
        spaces,
        ports: {} as never,
        staff: {
          recipients: async () => [
            { person_id: proPersonId, role: 'professional', name: 'Ana', email: 'ana@ex.test' },
            { person_id: receptionPersonId, role: 'manager', name: 'Rec', email: 'rec@ex.test' },
          ],
        },
        senders: { push: { send: sendPush, getReceipts: async () => ({}) } },
        links: { manage: 'https://a.test', series: 'https://a.test/s' },
      };

      const ev = createEnvelope({
        event_type: 'scheduling.appointment.confirmed.v1',
        tenant_id: tenantId,
        occurred_at: new Date('2026-12-28T12:00:00.000Z'),
        actor: { id: 'consumer-1', type: 'user' },
        correlation_id: newId(),
        data: {
          appointment_id: apptId,
          business_id: newId(),
          branch_id: branchId,
          consumer_id: newId(),
          professional_id: proId,
          item_kind: 'service',
          item_id: newId(),
          to_state: 'CONFIRMADO',
          start_at: '2026-12-29T14:00:00.000Z',
          timezone: 'America/Sao_Paulo',
        },
      });

      const consumer = staffAppointmentsConsumer(() => deps);
      const first = await consumer.handle(null as never, ev);
      expect(first).toBe('dispatched');
      expect(sendPush).toHaveBeenCalledTimes(1);
      expect(sendPush).toHaveBeenCalledWith(expect.objectContaining({ token: 'ExponentPushToken[rec]' }));

      // Reentrega do mesmo evento -> idempotente (não reenvia push nem duplica central)
      const second = await consumer.handle(null as never, ev);
      expect(second).toBe('duplicate');
      expect(sendPush).toHaveBeenCalledTimes(1);

      // P28: GET /v1/tenant/notifications exige auth + papel
      expect((await app.inject({ method: 'GET', url: '/v1/tenant/notifications' })).statusCode).toBe(401);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/v1/tenant/notifications',
            headers: { ...actorHeaders('consumer', newId()), [TENANT_HEADER]: tenantId },
          })
        ).statusCode,
      ).toBe(403);

      // Recepção vê a notificação gravada no banco (sem PII)
      const listRec = await app.inject({
        method: 'GET',
        url: '/v1/tenant/notifications',
        headers: { ...actorHeaders('staff', receptionPersonId), [TENANT_HEADER]: tenantId, [ROLES_HEADER]: 'manager' },
      });
      expect(listRec.statusCode).toBe(200);
      const items = (listRec.json() as { items: { notification_id: string; type_code: string; body: string }[] }).items;
      expect(items).toHaveLength(1);
      expect(items[0]?.type_code).toBe('appointment.created');
      expect(items[0]?.body).not.toContain('ana@ex.test');

      // SSE /v1/tenant/notifications/stream: exige auth, envia retry e evento, e respeita last-event-id
      expect((await app.inject({ method: 'GET', url: '/v1/tenant/notifications/stream' })).statusCode).toBe(401);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/v1/tenant/notifications/stream',
            headers: { ...actorHeaders('consumer', newId()), [TENANT_HEADER]: tenantId },
          })
        ).statusCode,
      ).toBe(403);

      const streamRes = await app.inject({
        method: 'GET',
        url: '/v1/tenant/notifications/stream',
        headers: { ...actorHeaders('staff', receptionPersonId), [TENANT_HEADER]: tenantId, [ROLES_HEADER]: 'manager' },
      });
      expect(streamRes.statusCode).toBe(200);
      expect(streamRes.headers['content-type']).toContain('text/event-stream');
      expect(streamRes.headers['cache-control']).toBe('no-cache');
      expect(streamRes.body).toContain('retry: 15000');
      expect(streamRes.body).toContain('event: notification');
      expect(streamRes.body).toContain(items[0]!.notification_id);

      const streamResume = await app.inject({
        method: 'GET',
        url: '/v1/tenant/notifications/stream',
        headers: {
          ...actorHeaders('staff', receptionPersonId),
          [TENANT_HEADER]: tenantId,
          [ROLES_HEADER]: 'manager',
          'last-event-id': items[0]!.notification_id,
        },
      });
      expect(streamResume.statusCode).toBe(200);
      expect(streamResume.body).toContain('retry: 15000');
      expect(streamResume.body).not.toContain('event: notification');
    } finally {
      await app.close();
    }
  });
});

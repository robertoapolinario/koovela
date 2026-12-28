import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { ownerDailyDigestJob } from '../dispatch/owner-digest-job.ts';
import type { StaffTransport } from '../dispatch/staff.ts';
import { domainModule } from '../index.ts';
import { notificationPlugin } from '../plugin.ts';

let env: NotificationEnv;
const SVC_TOKEN = 's'.repeat(40);

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

describe('notification — avisos à equipe, resumo diário e POST /v1/internal/notifications (011)', () => {
  it('registra owner-daily-digest junto de dispatch-due em domainModule.jobs', () => {
    const names = (domainModule.jobs ?? []).map((j) => j.name);
    expect(names).toContain('dispatch-due');
    expect(names).toContain('owner-daily-digest');
  });

  it('ownerDailyDigestJob dispara runOwnerDailyDigest apenas para filiais habilitadas na hora local', async () => {
    const sendDigestEmail = vi.fn(async () => undefined);
    const b1 = newId();
    const b2 = newId();
    const job = ownerDailyDigestJob({
      loadBranches: async () => [
        {
          tenantId: newId(),
          branchId: b1,
          branchName: 'Matriz SP',
          timezone: 'America/Sao_Paulo',
          ownerEmail: 'dono@exemplo.com',
          ownerDailyDigest: true,
          digestHour: 20,
        },
        {
          tenantId: newId(),
          branchId: b2,
          branchName: 'Filial Desligada',
          timezone: 'America/Sao_Paulo',
          ownerEmail: 'dono2@exemplo.com',
          ownerDailyDigest: false,
          digestHour: 20,
        },
      ],
      getSummary: async () => ({ appointmentsCount: 5, cancelledCount: 1, noShowCount: 0, revenueCents: 35_000n }),
      sender: { sendDigestEmail },
      now: () => new Date('2026-12-20T23:00:00.000Z'), // 20:00 BRT
    });

    const sent = await job.run(null as never);
    expect(sent).toBe(1);
    expect(sendDigestEmail).toHaveBeenCalledTimes(1);
    expect(sendDigestEmail).toHaveBeenCalledWith(
      'dono@exemplo.com',
      'Resumo diário — Matriz SP',
      expect.stringContaining('R$ 350,00'),
    );
  });

  it('POST /v1/internal/notifications valida token e idempotência, despacha equipe (push+SSE) e enfileira consumidor', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const pushCalls: string[] = [];
    const sseCalls: string[] = [];
    const staffTransport: StaffTransport = {
      sendPush: async (userId) => {
        pushCalls.push(userId);
      },
      publishSse: async (_tid, branchId, evt) => {
        sseCalls.push(`${branchId}:${evt.kind}`);
      },
    };

    const app = Fastify({ logger: false });
    await app.register(notificationPlugin, {
      spaces,
      serviceToken: SVC_TOKEN,
      staffTransport,
    });

    try {
      // Sem token -> 401
      const noAuth = await app.inject({
        method: 'POST',
        url: '/v1/internal/notifications',
        headers: { 'idempotency-key': 'k-1', 'x-tenant-id': tenantId },
        payload: { type_code: 'security.alert', recipient: { kind: 'owner', id: newId() } },
      });
      expect(noAuth.statusCode).toBe(401);

      // Sem Idempotency-Key -> 400
      const noKey = await app.inject({
        method: 'POST',
        url: '/v1/internal/notifications',
        headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId },
        payload: { type_code: 'security.alert', recipient: { kind: 'owner', id: newId() } },
      });
      expect(noKey.statusCode).toBe(400);

      // Destinatário equipe -> 202 e aciona dispatchStaffNotification (push + SSE)
      const ownerId = newId();
      const branchId = newId();
      const staffRes = await app.inject({
        method: 'POST',
        url: '/v1/internal/notifications',
        headers: {
          authorization: `Bearer ${SVC_TOKEN}`,
          'idempotency-key': `staff-${newId()}`,
          'x-tenant-id': tenantId,
        },
        payload: {
          type_code: 'appointment.created',
          recipient: { kind: 'owner', id: ownerId },
          appointment_id: newId(),
          variables: {
            branch_id: branchId,
            title: 'Novo agendamento',
            body: 'Horário confirmado às 14:00',
            push_token: 'ExponentPushToken[test]',
          },
        },
      });
      expect(staffRes.statusCode).toBe(202);
      expect(staffRes.json()).toMatchObject({ accepted: true, dispatched: 'staff', sse_broadcasted: true });
      expect(pushCalls).toEqual([ownerId]);
      expect(sseCalls).toEqual([`${branchId}:appointment.created`]);

      // Destinatário consumidor -> 202 e grava em notification_message de forma idempotente
      const consumerId = newId();
      const idemKey = `consumer-${newId()}`;
      const c1 = await app.inject({
        method: 'POST',
        url: '/v1/internal/notifications',
        headers: {
          authorization: `Bearer ${SVC_TOKEN}`,
          'idempotency-key': idemKey,
          'x-tenant-id': tenantId,
        },
        payload: {
          type_code: 'policy.fee_applied',
          recipient: { kind: 'consumer', id: consumerId },
          appointment_id: newId(),
          variables: { amount_cents: 2500 },
        },
      });
      expect(c1.statusCode).toBe(202);
      expect(c1.json()).toMatchObject({ accepted: true, dispatched: 'consumer', queued: true });

      const c2 = await app.inject({
        method: 'POST',
        url: '/v1/internal/notifications',
        headers: {
          authorization: `Bearer ${SVC_TOKEN}`,
          'idempotency-key': idemKey,
          'x-tenant-id': tenantId,
        },
        payload: {
          type_code: 'policy.fee_applied',
          recipient: { kind: 'consumer', id: consumerId },
          appointment_id: newId(),
          variables: { amount_cents: 2500 },
        },
      });
      expect(c2.statusCode).toBe(202);

      const rows = await spaces.tenant(tenantId)
        .selectFrom('notification_message')
        .select(['idempotency_key', 'type_code'])
        .where('idempotency_key', '=', idemKey)
        .execute();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.type_code).toBe('policy.fee_applied');
    } finally {
      await app.close();
    }
  });
});

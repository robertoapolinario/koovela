import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import type { NotificationPorts } from '../clients/ports.ts';
import { DbManageLinkStore } from '../manage-link/db-manage-link.ts';
import { notificationPlugin } from '../plugin.ts';

let env: NotificationEnv;

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

describe('notification — link de gestão remarcar/cancelar com OTP real (011 item 6, REQ-NOT-020..023)', () => {
  it('bloqueia quando token é inválido (404), quando OTP é inválido (401 sem alterar 009) e executa 009 só com OTP válido', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const appointmentId = newId();
    const consumerId = newId();
    const challengeId = newId();
    const newStart = '2027-02-10T15:00:00.000Z';

    const store = new DbManageLinkStore(spaces);
    const { token } = await store.issue({
      tenantId,
      appointmentId,
      consumerId,
      appointmentAt: new Date('2027-02-05T14:00:00.000Z'),
    });

    const otpCalls: Array<{ challengeId: string; consumerId: string; code: string }> = [];
    const cancelCalls: Array<{ tenantId: string; appointmentId: string; consumerId: string }> = [];
    const rescheduleCalls: Array<{ tenantId: string; appointmentId: string; consumerId: string; startsAt: string }> = [];

    const ports: NotificationPorts = {
      contact: async () => null,
      businesses: async () => [],
      itemName: async () => null,
      appointmentState: async () => 'CONFIRMADO',
      verifyManageOtp: async (input) => {
        otpCalls.push(input);
        return { verified: input.code === '123456' };
      },
      cancelAppointment: async (input) => {
        cancelCalls.push(input);
        return { appointment_id: input.appointmentId, state: 'CANCELADO_USUARIO' };
      },
      rescheduleAppointment: async (input) => {
        rescheduleCalls.push(input);
        return { appointment_id: newId(), state: 'CONFIRMADO', starts_at: input.startsAt };
      },
    };

    const app = Fastify({ logger: false });
    await app.register(notificationPlugin, { spaces, ports });
    await app.ready();

    try {
      // Token inexistente -> 404, nada chamado em 003/009
      const ghostToken = Buffer.concat([uuidToBin(newId()), Buffer.alloc(16, 7)]).toString('base64url');
      const badToken = await app.inject({
        method: 'POST',
        url: `/v1/a/${ghostToken}/cancel`,
        payload: { challenge_id: challengeId, otp_code: '123456' },
      });
      expect(badToken.statusCode).toBe(404);
      expect(otpCalls).toHaveLength(0);
      expect(cancelCalls).toHaveLength(0);

      // OTP inválido -> 401, ZERO chamadas para a 009
      const badOtpCancel = await app.inject({
        method: 'POST',
        url: `/v1/a/${token}/cancel`,
        payload: { challenge_id: challengeId, otp_code: '000000' },
      });
      expect(badOtpCancel.statusCode).toBe(401);
      expect(otpCalls).toHaveLength(1);
      expect(cancelCalls).toHaveLength(0);

      const badOtpReschedule = await app.inject({
        method: 'POST',
        url: `/v1/a/${token}/reschedule`,
        payload: { challenge_id: challengeId, otp_code: '000000', starts_at: newStart },
      });
      expect(badOtpReschedule.statusCode).toBe(401);
      expect(rescheduleCalls).toHaveLength(0);

      // OTP válido -> remarca pela 009
      const okReschedule = await app.inject({
        method: 'POST',
        url: `/v1/a/${token}/reschedule`,
        payload: { challenge_id: challengeId, otp_code: '123456', starts_at: newStart },
      });
      expect(okReschedule.statusCode).toBe(200);
      expect(rescheduleCalls).toHaveLength(1);
      expect(rescheduleCalls[0]).toMatchObject({ tenantId, appointmentId, consumerId, startsAt: newStart });

      // OTP válido -> cancela pela 009
      const okCancel = await app.inject({
        method: 'POST',
        url: `/v1/a/${token}/cancel`,
        payload: { challenge_id: challengeId, otp_code: '123456', reason: 'Imprevisto' },
      });
      expect(okCancel.statusCode).toBe(200);
      expect(okCancel.json()).toEqual({ appointment_id: appointmentId, state: 'CANCELADO_USUARIO' });
      expect(cancelCalls).toHaveLength(1);
      expect(cancelCalls[0]).toMatchObject({ tenantId, appointmentId, consumerId });
    } finally {
      await app.close();
    }
  });
});

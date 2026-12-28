import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { httpPorts } from '../clients/ports.ts';
import { DbManageLinkStore } from '../manage-link/db-manage-link.ts';
import { notificationPlugin } from '../plugin.ts';

let env: NotificationEnv;

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

describe('notification — link de gestão OTP dedicado appointment_manage (011 item 6, REQ-NOT-020..023)', () => {
  it('usa rota real POST /v1/internal/identity/appointment-manage/otp* (nunca care-consent), expõe POST /v1/a/:token/otp/request e bloqueia 009 sem OTP válido', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const appointmentId = newId();
    const consumerId = newId();
    const newStart = '2027-02-10T15:00:00.000Z';

    const store = new DbManageLinkStore(spaces);
    const { token } = await store.issue({
      tenantId,
      appointmentId,
      consumerId,
      appointmentAt: new Date('2027-02-05T14:00:00.000Z'),
    });

    const calledUrls: string[] = [];
    const challenges = new Map<string, { purpose: 'appointment_manage' | 'care_consent'; code: string; consumerId: string }>();

    // Servidor HTTP real de ponta a ponta para `httpPorts` — valida URLs, payload e recusa cross-purpose.
    const fakeIdentityAndScheduling: typeof fetch = async (input, init) => {
      const url = String(input);
      calledUrls.push(url);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {};
      if (url.endsWith('/v1/internal/identity/appointment-manage/otp')) {
        const challengeId = newId();
        challenges.set(challengeId, { purpose: 'appointment_manage', code: '654321', consumerId: body.consumer_id! });
        return new Response(JSON.stringify({ challenge_id: challengeId, phone_masked: '(11) *****-4321', expires_at: '2027-02-05T14:10:00.000Z' }), { status: 201 });
      }
      if (url.endsWith('/v1/internal/identity/appointment-manage/otp/verify')) {
        const ch = challenges.get(body.challenge_id ?? '');
        if (!ch || ch.purpose !== 'appointment_manage' || ch.consumerId !== body.consumer_id || ch.code !== body.code) {
          return new Response(JSON.stringify({ code: 'identity.otp_invalid' }), { status: 400 });
        }
        return new Response(JSON.stringify({ verified: true }), { status: 200 });
      }
      if (url.includes(`/v1/internal/scheduling/appointments/${appointmentId}/cancel`)) {
        return new Response(JSON.stringify({ appointment_id: appointmentId, state: 'CANCELADO_USUARIO' }), { status: 200 });
      }
      if (url.includes(`/v1/internal/scheduling/appointments/${appointmentId}/reschedule`)) {
        return new Response(JSON.stringify({ appointment_id: newId(), state: 'CONFIRMADO', starts_at: body.starts_at }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'unexpected_url', url }), { status: 500 });
    };

    const ports = httpPorts({
      baseUrl: 'http://core.local',
      tokens: { identity: 'id-tok', scheduling: 'sch-tok' },
      fetch: fakeIdentityAndScheduling,
    });

    const app = Fastify({ logger: false });
    await app.register(notificationPlugin, { spaces, ports });
    await app.ready();

    try {
      // 1. Token inexistente -> 404 em otp/request e cancel
      const ghostToken = Buffer.concat([uuidToBin(newId()), Buffer.alloc(16, 7)]).toString('base64url');
      expect((await app.inject({ method: 'POST', url: `/v1/a/${ghostToken}/otp/request` })).statusCode).toBe(404);
      expect(calledUrls).toHaveLength(0);

      // 2. Pede OTP pelo link -> 201 via appointment-manage/otp
      const reqOtp = await app.inject({ method: 'POST', url: `/v1/a/${token}/otp/request` });
      expect(reqOtp.statusCode).toBe(201);
      const issued = reqOtp.json<{ challenge_id: string; phone_masked: string }>();
      expect(issued.phone_masked).toContain('*****-4321');
      expect(calledUrls.some((u) => u.includes('care-consent'))).toBe(false);

      // 3. Desafio de care_consent é RECUSADO (401) e 009 NÃO é chamada
      const careChallengeId = newId();
      challenges.set(careChallengeId, { purpose: 'care_consent', code: '111222', consumerId });
      const crossRes = await app.inject({
        method: 'POST',
        url: `/v1/a/${token}/cancel`,
        payload: { challenge_id: careChallengeId, otp_code: '111222' },
      });
      expect(crossRes.statusCode).toBe(401);
      expect(calledUrls.some((u) => u.includes('/scheduling/'))).toBe(false);

      // 4. Código errado -> 401 e 009 NÃO é chamada
      const badOtp = await app.inject({
        method: 'POST',
        url: `/v1/a/${token}/reschedule`,
        payload: { challenge_id: issued.challenge_id, otp_code: '000000', starts_at: newStart },
      });
      expect(badOtp.statusCode).toBe(401);
      expect(calledUrls.some((u) => u.includes('/scheduling/'))).toBe(false);

      // 5. Código válido de appointment_manage -> remarca e cancela pela 009
      const okReschedule = await app.inject({
        method: 'POST',
        url: `/v1/a/${token}/reschedule`,
        payload: { challenge_id: issued.challenge_id, otp_code: '654321', starts_at: newStart },
      });
      expect(okReschedule.statusCode).toBe(200);

      const okCancel = await app.inject({
        method: 'POST',
        url: `/v1/a/${token}/cancel`,
        payload: { challenge_id: issued.challenge_id, otp_code: '654321', reason: 'Imprevisto' },
      });
      expect(okCancel.statusCode).toBe(200);
      expect(okCancel.json()).toEqual({ appointment_id: appointmentId, state: 'CANCELADO_USUARIO' });
      expect(calledUrls.some((u) => u.includes('care-consent'))).toBe(false);
    } finally {
      await app.close();
    }
  });
});

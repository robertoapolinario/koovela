import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authorizer, buildGateway } from '@koovela/gateway';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { credentialIssuer } from '@koovela/testing-isolation';
import { GW_TOKEN, startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { httpPorts } from '../clients/ports.ts';
import { DbManageLinkStore } from '../manage-link/db-manage-link.ts';
import { notificationPlugin } from '../plugin.ts';

let env: NotificationEnv;

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

describe('notification — link de gestão OTP dedicado appointment_manage passando pelo gateway (011 item 6, REQ-NOT-020..023)', () => {
  it('segue o contrato (otp_challenge_id, code, start), passa pelo gateway e bloqueia 009 sem OTP appointment_manage válido', async () => {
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
    const seenOtpIps: string[] = [];
    const challenges = new Map<string, { purpose: 'appointment_manage' | 'care_consent'; code: string; consumerId: string }>();

    const coreFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calledUrls.push(url);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {};
      if (url.endsWith('/v1/internal/identity/appointment-manage/otp')) {
        if (body.ip) seenOtpIps.push(body.ip);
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
      fetch: coreFetch,
    });

    const core = Fastify({ logger: false });
    await core.register(notificationPlugin, { spaces, ports, gatewayToken: GW_TOKEN });
    await core.ready();

    const issuer = credentialIssuer();
    const gwFetch = (async (url: URL | string, init: RequestInit = {}) => {
      const u = new URL(String(url));
      const r = await core.inject({
        method: (init.method ?? 'GET') as 'GET' | 'POST',
        url: u.pathname + u.search,
        headers: init.headers as Record<string, string>,
        ...(init.body ? { payload: String(init.body) } : {}),
      });
      return new Response(r.body, {
        status: r.statusCode,
        headers: { 'content-type': String(r.headers['content-type'] ?? 'application/json') },
      });
    }) as typeof fetch;

    const gateway = await buildGateway({
      version: 't',
      corsAllowedOrigins: [],
      probes: [],
      rateLimit: { max: 1000, windowSeconds: 60 },
      authn: { jwks: () => issuer.jwks(), revoked: { exists: async () => 0 } },
      core: {
        coreUrl: 'http://core',
        fetch: gwFetch,
        gatewayToken: GW_TOKEN,
        authorize: authorizer({
          context: async (a) => ({ subject_id: a.subject_id, roles: [{ role: 'consumer' }] }) as never,
          record: async () => undefined,
        }),
      },
    });

    try {
      // 1. Token inexistente -> 404 passando pelo gateway
      const ghostToken = Buffer.concat([uuidToBin(newId()), Buffer.alloc(16, 7)]).toString('base64url');
      expect((await gateway.inject({ method: 'POST', url: `/v1/a/${ghostToken}/otp/request` })).statusCode).toBe(404);
      expect(calledUrls).toHaveLength(0);

      // 2. Dois clientes atrás do gateway chegam à 003 com IPs diferentes (não dividem limite de 20/h)
      const reqOtp = await gateway.inject({
        method: 'POST',
        url: `/v1/a/${token}/otp/request`,
        headers: { 'cf-connecting-ip': '198.51.100.10' },
      });
      expect(reqOtp.statusCode).toBe(201);
      const reqOtp2 = await gateway.inject({
        method: 'POST',
        url: `/v1/a/${token}/otp/request`,
        headers: { 'cf-connecting-ip': '198.51.100.20' },
      });
      expect(reqOtp2.statusCode).toBe(201);
      expect(seenOtpIps).toEqual(['198.51.100.10', '198.51.100.20']);
      const issued = reqOtp.json<{ challenge_id: string; phone_masked: string }>();
      expect(issued.phone_masked).toContain('*****-4321');
      expect(calledUrls.some((u) => u.includes('care-consent'))).toBe(false);

      // 3. Desafio de care_consent é RECUSADO (401) e 009 NÃO é chamada
      const careChallengeId = newId();
      challenges.set(careChallengeId, { purpose: 'care_consent', code: '111222', consumerId });
      const crossRes = await gateway.inject({
        method: 'POST',
        url: `/v1/a/${token}/cancel`,
        payload: { otp_challenge_id: careChallengeId, code: '111222' },
      });
      expect(crossRes.statusCode).toBe(401);
      expect(calledUrls.some((u) => u.includes('/scheduling/'))).toBe(false);

      // 4. Código errado -> 401 e 009 NÃO é chamada
      const badOtp = await gateway.inject({
        method: 'POST',
        url: `/v1/a/${token}/reschedule`,
        payload: { otp_challenge_id: issued.challenge_id, code: '000000', start: newStart },
      });
      expect(badOtp.statusCode).toBe(401);
      expect(calledUrls.some((u) => u.includes('/scheduling/'))).toBe(false);

      // 5. Código válido de appointment_manage -> remarca e cancela pela 009 passando pelo gateway
      const okReschedule = await gateway.inject({
        method: 'POST',
        url: `/v1/a/${token}/reschedule`,
        payload: { otp_challenge_id: issued.challenge_id, code: '654321', start: newStart },
      });
      expect(okReschedule.statusCode).toBe(200);

      const okCancel = await gateway.inject({
        method: 'POST',
        url: `/v1/a/${token}/cancel`,
        payload: { otp_challenge_id: issued.challenge_id, code: '654321', reason: 'Imprevisto' },
      });
      expect(okCancel.statusCode).toBe(200);
      expect(okCancel.json()).toEqual({ appointment_id: appointmentId, state: 'CANCELADO_USUARIO' });
      expect(calledUrls.some((u) => u.includes('care-consent'))).toBe(false);
    } finally {
      await gateway.close();
      await core.close();
    }
  });
});

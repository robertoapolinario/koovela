import { FakePaymentProvider } from '@koovela/platform-payments';
import {
  ACTOR_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
} from '@koovela/platform-tenancy';
import { withFlag } from '@koovela/testing/with-flag';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerCheckoutRoutes } from '../http/checkout.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

const GW = 'gw-secret';
const TENANT_ID = '01900000-0000-7000-8000-000000000001';
const APPOINTMENT_ID = '01900000-0000-7000-8000-000000000099';
const CONSUMER_ID = '01900000-0000-7000-8000-000000000010';

const CONSUMER_HEADERS = {
  [GATEWAY_TOKEN_HEADER]: GW,
  'x-tenant-id': TENANT_ID,
  [ACTOR_HEADER]: encodeActor({
    kind: 'consumer',
    subject_id: CONSUMER_ID,
    tenant_id: TENANT_ID,
    auth_time: Math.floor(Date.now() / 1000),
    session_id: '01900000-0000-7000-8000-000000000011',
  }),
  [ROLES_HEADER]: 'consumer',
  'idempotency-key': 'idem-kill-switch-test',
};

withFlag('payments.checkout_kill', [true, false], (on, flags) => {
  it(
    on
      ? 'payments.checkout_kill ativo bloqueia o checkout com 503 payments.psp_unavailable'
      : 'payments.checkout_kill desligado permite o checkout normalmente (201)',
    async () => {
      const app = Fastify();
      registerCheckoutRoutes(app, {
        tenantDb: () => ({}) as never,
        platformDb: {} as never,
        provider: new FakePaymentProvider(),
        gatewayToken: () => GW,
        isCheckoutKillActive: () => Boolean(flags['payments.checkout_kill']),
      });

      const res = await app.inject({
        method: 'POST',
        url: `/v1/consumer/appointments/${APPOINTMENT_ID}/payments`,
        headers: CONSUMER_HEADERS,
        payload: { method: 'pix' },
      });

      if (on) {
        expect(res.statusCode).toBe(503);
      } else {
        expect(res.statusCode).toBe(201);
        expect(res.json().state).toBe('pending');
      }
    },
  );
});

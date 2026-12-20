import { FakePaymentProvider } from '@koovela/platform-payments';
import {
  ACTOR_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
} from '@koovela/platform-tenancy';
import { withFlag } from '@koovela/testing/with-flag';
import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { registerCheckoutRoutes } from '../http/checkout.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

/**
 * Flags da 012 ligadas e desligadas no checkout (T060; REQ-FLG-013): `payments.enabled` (liberação do
 * domínio) e `payments.checkout_kill` (interruptor de emergência com `safe_value: true` em
 * `packages/contracts/flags/flags.yaml`: desligar `false` para parar pagamentos em todos os tenants;
 * ligada `true` libera a operação normal). Domínio desligado responde 403 `payments.disabled` (vale
 * antes do interruptor); `payments.checkout_kill = false` responde 503 `payments.psp_unavailable`;
 * com ambas ligadas (`true`), o checkout cobra (201 `pending`).
 */
const GW = 'gw-secret';
const TENANT_ID = '01900000-0000-7000-8000-000000000001';
const CONSUMER_ID = '01900000-0000-7000-8000-000000000010';

function headers() {
  return {
    [GATEWAY_TOKEN_HEADER]: GW,
    'x-tenant-id': TENANT_ID,
    [ACTOR_HEADER]: encodeActor({
      kind: 'consumer',
      subject_id: CONSUMER_ID,
      tenant_id: TENANT_ID,
      auth_time: Math.floor(Date.now() / 1000),
      session_id: randomUUID(),
    }),
    [ROLES_HEADER]: 'consumer',
    'idempotency-key': `idem-flags-${randomUUID()}`,
  };
}

async function pay(enabled: boolean, checkoutKill: boolean) {
  const app = Fastify();
  registerCheckoutRoutes(app, {
    tenantDb: () => ({}) as never,
    platformDb: {} as never,
    provider: new FakePaymentProvider(),
    gatewayToken: () => GW,
    isPaymentsEnabled: () => enabled,
    // `payments.checkout_kill` tem `safe_value: true` em flags.yaml: false = interruptor acionado (bloqueia).
    isCheckoutKillActive: () => !checkoutKill,
  });
  const res = await app.inject({
    method: 'POST',
    url: `/v1/consumer/appointments/${randomUUID()}/payments`,
    headers: headers(),
    payload: { method: 'pix' },
  });
  await app.close();
  return res;
}

withFlag('payments.enabled', [true, false], (enabled) => {
  withFlag('payments.checkout_kill', [true, false], (checkoutKill) => {
    const expected = !enabled
      ? { status: 403, code: 'payments.disabled' }
      : !checkoutKill
        ? { status: 503, code: 'payments.psp_unavailable' }
        : null;
    it(
      expected
        ? `checkout barrado com ${expected.status} ${expected.code} (payments.enabled=${enabled}, payments.checkout_kill=${checkoutKill})`
        : 'checkout liberado com payments.enabled ligada e payments.checkout_kill ligada',
      async () => {
        const res = await pay(enabled, checkoutKill);
        if (expected) {
          expect(res.statusCode).toBe(expected.status);
          expect(res.json()).toMatchObject({ code: expected.code });
        } else {
          expect(res.statusCode, res.body).toBe(201);
          expect(res.json().state).toBe('pending');
        }
      },
    );
  });
});

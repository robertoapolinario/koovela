import { AppError } from '@koovela/platform-errors';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { BalanceOpInput, BalanceState } from '../balances/ledger.ts';
import { ListMyBalancesResponse } from '@koovela/sdk/zod/payments';
import { registerBalanceRoutes, registerRecurringConsentRoute } from './balances.ts';

const GW = 'gw-secret';
const SVC = 'svc-payments-token-0123456789abcdef-0123';
const TENANT = '01900000-0000-7000-8000-000000000001';
const ACCOUNT = '01900000-0000-7000-8000-000000000050';
const APPT = '01900000-0000-7000-8000-000000000060';
const CONSUMER = '01900000-0000-7000-8000-000000000020';
const SLUG = 'studio-ana';

function build() {
  const applied: (BalanceOpInput & { tenantId: string })[] = [];
  let available = 1;
  const app = Fastify();
  app.setErrorHandler((err, _req, reply) => {
    const e = err as AppError;
    void reply.status(e.status ?? 500).send({ code: e.code });
  });
  registerBalanceRoutes(app, {
    tenantDb: () => ({}) as never,
    gatewayToken: () => GW,
    serviceToken: () => SVC,
    ops: {
      async apply(tenantId, input) {
        applied.push({ tenantId, ...input });
        if (input.op === 'reserve') {
          if (available < 1) throw new AppError('payments.insufficient_balance', 409);
          available -= 1;
        }
        return { account_id: input.accountId, balance: 1, reserved: 1 - available, available, expires_at: null } satisfies BalanceState;
      },
      async listMine(_tenantId, consumerId) {
        return consumerId === CONSUMER ? [{ account_id: ACCOUNT, balance: 5, reserved: 1, available: 4, expires_at: '2027-06-30T03:00:00.000Z' }] : [];
      },
    },
  });
  return { app, applied };
}

const service = (extra: Record<string, string> = {}) => ({ authorization: `Bearer ${SVC}`, 'x-tenant-id': TENANT, 'idempotency-key': 'idem-0001', ...extra });

describe('saldos (T054): balanceOperation e listMyBalances', () => {
  it('balanceOperation: só com a credencial de serviço; reserva aplica e a segunda sem saldo dá 409', async () => {
    const { app, applied } = build();
    const url = `/v1/internal/payments/balances/${ACCOUNT}/reserve`;
    const ok = await app.inject({ method: 'POST', url, headers: service(), payload: { appointment_id: APPT } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ account_id: ACCOUNT, available: 0 });
    expect(applied[0]).toMatchObject({ tenantId: TENANT, accountId: ACCOUNT, op: 'reserve', appointmentId: APPT });

    const again = await app.inject({ method: 'POST', url, headers: service({ 'idempotency-key': 'idem-0002' }), payload: { appointment_id: '01900000-0000-7000-8000-000000000061' } });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ code: 'payments.insufficient_balance' });

    expect((await app.inject({ method: 'POST', url, headers: { ...service(), authorization: 'Bearer wrong' }, payload: { appointment_id: APPT } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url, headers: { 'x-tenant-id': TENANT, 'idempotency-key': 'idem-0003' }, payload: { appointment_id: APPT } })).statusCode).toBe(401);
  });

  it('balanceOperation: op fora do contrato, sem Idempotency-Key ou corpo inválido dão 400', async () => {
    const { app, applied } = build();
    const base = `/v1/internal/payments/balances/${ACCOUNT}`;
    expect((await app.inject({ method: 'POST', url: `${base}/credit`, headers: service(), payload: { appointment_id: APPT } })).statusCode).toBe(400);
    const { 'idempotency-key': _drop, ...noIdem } = service();
    expect((await app.inject({ method: 'POST', url: `${base}/consume`, headers: noIdem, payload: { appointment_id: APPT } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `${base}/release`, headers: service(), payload: { appointment_id: 'x' } })).statusCode).toBe(400);
    expect(applied).toHaveLength(0);
  });

  it('listMyBalances: o consumidor vê só os próprios saldos; sem ator confiável, 401', async () => {
    const { app } = build();
    const headers = {
      [GATEWAY_TOKEN_HEADER]: GW,
      'x-tenant-id': TENANT,
      [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: CONSUMER, session_id: CONSUMER, auth_time: 0, tenant_id: TENANT } as never),
      [ROLES_HEADER]: 'consumer',
    };
    const r = await app.inject({ method: 'GET', url: `/v1/consumer/businesses/${SLUG}/balances`, headers });
    expect(r.statusCode).toBe(200);
    expect(ListMyBalancesResponse.safeParse(r.json()).success).toBe(true);
    expect(r.json()).toEqual({ items: [{ account_id: ACCOUNT, balance: 5, reserved: 1, available: 4, expires_at: '2027-06-30T03:00:00.000Z' }] });
    expect((await app.inject({ method: 'GET', url: `/v1/consumer/businesses/${SLUG}/balances`, headers: { ...headers, [GATEWAY_TOKEN_HEADER]: 'wrong' } })).statusCode).toBe(401);
  });
});

describe('consentimento recorrente (getRecurringConsent, para a 013)', () => {
  it('só com a credencial de serviço; 200 com o cartão, 404 sem consentimento e 400 com id inválido', async () => {
    const app = Fastify();
    app.setErrorHandler((err, _req, reply) => {
      const e = err as AppError;
      void reply.status(e.status ?? 500).send({ code: e.code });
    });
    registerRecurringConsentRoute(app, {
      serviceToken: () => SVC,
      findRecurringConsent: async (consumerId) => (consumerId === CONSUMER ? { saved_card_id: 'card_1', consent_recurring_at: '2026-12-01T10:00:00.000Z' } : null),
    });
    const url = (id: string) => `/v1/internal/payments/consumers/${id}/recurring-consent`;
    const auth = { authorization: `Bearer ${SVC}` };
    const ok = await app.inject({ method: 'GET', url: url(CONSUMER), headers: auth });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ saved_card_id: 'card_1', consent_recurring_at: '2026-12-01T10:00:00.000Z' });
    expect(Object.keys(ok.json())).not.toContain('psp_card_token');
    const none = await app.inject({ method: 'GET', url: url(ACCOUNT), headers: auth });
    expect(none.statusCode).toBe(404);
    expect(none.json()).toEqual({ code: 'payments.recurring_consent_not_found' });
    expect((await app.inject({ method: 'GET', url: url('x'), headers: auth })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: url(CONSUMER) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: url(CONSUMER), headers: { authorization: 'Bearer nope' } })).statusCode).toBe(401);
  });
});

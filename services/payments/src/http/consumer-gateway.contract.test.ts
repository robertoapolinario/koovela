import { AppError } from '@koovela/platform-errors';
import { FakePaymentProvider } from '@koovela/platform-payments';
import {
  ACTOR_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
  TENANT_HEADER,
} from '@koovela/platform-tenancy';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { SchedulingPort } from '../clients/scheduling.ts';
import type { CatalogPackagePort } from '../clients/catalog.ts';
import { registerBalanceRoutes } from './balances.ts';
import { registerCheckoutRoutes } from './checkout.ts';
import { registerOnSiteRoutes } from './on-site.ts';

/**
 * T091 (spec 012): rotas de pagamento do consumidor sem `{slug}` atrás do gateway.
 * A credencial do consumidor não traz `tenant_id`, e o gateway descarta qualquer `X-Tenant-Id`
 * enviado pelo cliente antes de encaminhar ao core.
 */
const GW = 'gw-secret-token-for-t091-contract-test';
const SVC = 'svc-secret-token-for-t091-contract-test';
const TENANT_A = '01900000-0000-7000-8000-00000000000a';
const TENANT_B = '01900000-0000-7000-8000-00000000000b';
const CONSUMER_A = '01900000-0000-7000-8000-00000000001a';
const CONSUMER_B = '01900000-0000-7000-8000-00000000001b';
const APPT_A = '01900000-0000-7000-8000-0000000000a1';
const REQ_A = 'req_a1b2c3_1234567_1234567';
const PKG_A = '01900000-0000-7000-8000-0000000000c1';
const PKG_UNKNOWN = '01900000-0000-7000-8000-0000000000cf';

/**
 * Simula exatamente o encaminhamento do gateway (`tenant-resolution.ts` + `core-proxy.ts`)
 * para rotas `/v1/consumer/*` sem `{slug}`:
 * - descarta qualquer `x-tenant-id` enviado pelo cliente;
 * - encaminha `x-actor` sem `tenant_id`;
 * - encaminha `x-roles: consumer` e `x-gateway-token`.
 */
function gatewayForwardedConsumerHeaders(
  consumerId: string | null,
  clientExtraHeaders: Record<string, string> = {},
): Record<string, string> {
  const sanitized: Record<string, string> = { ...clientExtraHeaders };
  delete sanitized[TENANT_HEADER];
  delete sanitized['X-Tenant-Id'];
  if (!consumerId) {
    return sanitized;
  }
  return {
    ...sanitized,
    [GATEWAY_TOKEN_HEADER]: GW,
    [ACTOR_HEADER]: encodeActor({
      kind: 'consumer',
      subject_id: consumerId,
      auth_time: Math.floor(Date.now() / 1000),
      session_id: '01900000-0000-7000-8000-000000000099',
    }),
    [ROLES_HEADER]: 'consumer',
  };
}

function makeFakeTenantDb(tenantId: string) {
  const reqRow =
    tenantId === TENANT_A
      ? {
          id: REQ_A,
          appointment_id: APPT_A,
          consumer_id: CONSUMER_A,
          kind: 'remainder',
          state: 'pending',
          amount_cents: '7000',
          payment_id: null,
        }
      : undefined;

  const makeWhere = (table: string): Record<string, unknown> => {
    const obj: Record<string, unknown> = {
      executeTakeFirst: async () => (table === 'payments_payment_request' ? reqRow : undefined),
      execute: async () => undefined,
    };
    obj.where = () => obj;
    obj.limit = () => obj;
    obj.forUpdate = () => obj;
    return obj;
  };

  return {
    transaction: () => ({
      execute: async (fn: (trx: unknown) => Promise<unknown>) => {
        const trx = {
          insertInto: () => ({
            ignore: () => ({ values: () => ({ execute: async () => undefined }) }),
            values: () => ({ execute: async () => undefined }),
          }),
          updateTable: () => ({
            set: () => makeWhere('payments_payment'),
          }),
          selectFrom: (table: string) => ({
            select: () => makeWhere(table),
          }),
        };
        return fn(trx);
      },
    }),
    selectFrom: (table: string) => ({
      select: () => makeWhere(table),
    }),
  };
}

function buildApp() {
  const app = Fastify();
  app.setErrorHandler((err, _req, reply) => {
    const e = err as AppError;
    void reply.status(e.status ?? 500).send({ code: e.code ?? 'internal' });
  });

  const provider = new FakePaymentProvider();
  const seenTenants: Array<{ route: string; tenantId: string }> = [];

  const scheduling: SchedulingPort = {
    async getPaymentContext(tenantId, appointmentId) {
      if (tenantId === TENANT_A && appointmentId === APPT_A) {
        return {
          appointment_id: APPT_A,
          business_id: '01900000-0000-7000-8000-0000000000d1',
          branch_id: '01900000-0000-7000-8000-0000000000e1',
          consumer_id: CONSUMER_A,
          state: 'PENDENTE_PAGAMENTO',
          amount_cents: 10000n,
          amount_due_cents: 5000n,
          charge_kind: 'deposit',
          currency: 'BRL',
          hold_expires_at: null,
        };
      }
      return null;
    },
  };

  const catalog: CatalogPackagePort = {
    async getPackageForPurchase(tenantId, packageId) {
      if (tenantId === TENANT_A && packageId === PKG_A) {
        return {
          package_id: PKG_A,
          package_version_id: '01900000-0000-7000-8000-0000000000f1',
          business_id: '01900000-0000-7000-8000-0000000000d1',
          name: 'Pacote 5 sessões',
          sessions: 5,
          price_cents: 20000n,
          scope_branch_id: null,
          validity_days: 90,
          active: true,
        };
      }
      return null;
    },
  };

  registerCheckoutRoutes(app, {
    tenantDb: (tid) => makeFakeTenantDb(tid) as never,
    platformDb: {} as never,
    provider,
    gatewayToken: () => GW,
    scheduling,
    payAppointment: async (input) => {
      seenTenants.push({ route: 'payAppointment', tenantId: input.tenantId });
      return {
        payment_id: 'pay_0001',
        state: 'pending',
        method: input.method,
        amount: { amount_cents: 5000, currency: 'BRL' },
        pix: { qr_code_svg: '<svg/>', copy_paste: '000201', expires_at: '2027-01-01T00:00:00.000Z' },
      };
    },
    resolveTenantByAppointmentId: async (consumerId, appointmentId) => {
      const ctx = await scheduling.getPaymentContext(TENANT_A, appointmentId);
      if (ctx && ctx.consumer_id === consumerId) return TENANT_A;
      return undefined;
    },
  });

  registerOnSiteRoutes(app, {
    tenantDb: (tid) => makeFakeTenantDb(tid) as never,
    provider,
    gatewayToken: () => GW,
    resolveTenantByPaymentRequestId: async (consumerId, requestId) => {
      if (requestId === REQ_A && consumerId === CONSUMER_A) return TENANT_A;
      return undefined;
    },
  });

  registerBalanceRoutes(app, {
    tenantDb: (tid) => makeFakeTenantDb(tid) as never,
    provider,
    catalog,
    gatewayToken: () => GW,
    serviceToken: () => SVC,
    buyPackage: async (input) => {
      seenTenants.push({ route: 'buyPackage', tenantId: input.tenantId });
      return {
        payment_id: 'pay_pkg_1',
        state: 'pending',
        method: input.method,
        amount: { amount_cents: 20000, currency: 'BRL' },
        pix: { qr_code_svg: '<svg/>', copy_paste: '000201', expires_at: '2027-01-01T00:00:00.000Z' },
        credited_account_id: null,
      };
    },
    resolveTenantByPackageId: async (packageId) => {
      const pkg = await catalog.getPackageForPurchase(TENANT_A, packageId);
      return pkg ? TENANT_A : undefined;
    },
  });

  return { app, seenTenants };
}

describe('T091: rotas de pagamento do consumidor sem {slug} atrás do gateway', () => {
  it('payAppointment: dono sem tenant_id recebe 201 (mesmo tentando spoofar X-Tenant-Id); outro consumidor recebe 404; sem auth recebe 401', async () => {
    const { app, seenTenants } = buildApp();

    const r401 = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPT_A}/payments`,
      headers: { ...gatewayForwardedConsumerHeaders(null), 'idempotency-key': 'idem-t091-a-0' },
      payload: { method: 'pix' },
    });
    expect(r401.statusCode).toBe(401);

    const r201 = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPT_A}/payments`,
      headers: {
        ...gatewayForwardedConsumerHeaders(CONSUMER_A, { 'x-tenant-id': TENANT_B }),
        'idempotency-key': 'idem-t091-a-1',
      },
      payload: { method: 'pix' },
    });
    expect(r201.statusCode, r201.body).toBe(201);
    expect(seenTenants).toContainEqual({ route: 'payAppointment', tenantId: TENANT_A });

    const r404Other = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${APPT_A}/payments`,
      headers: {
        ...gatewayForwardedConsumerHeaders(CONSUMER_B, { 'x-tenant-id': TENANT_A }),
        'idempotency-key': 'idem-t091-a-2',
      },
      payload: { method: 'pix' },
    });
    expect(r404Other.statusCode).toBe(404);
  });

  it('getPaymentRequest e payPaymentRequest: dono sem tenant_id funciona; outro consumidor recebe 404; sem auth recebe 401', async () => {
    const { app } = buildApp();

    const get401 = await app.inject({
      method: 'GET',
      url: `/v1/consumer/payment-requests/${REQ_A}`,
      headers: gatewayForwardedConsumerHeaders(null),
    });
    expect(get401.statusCode).toBe(401);

    const get200 = await app.inject({
      method: 'GET',
      url: `/v1/consumer/payment-requests/${REQ_A}`,
      headers: gatewayForwardedConsumerHeaders(CONSUMER_A, { 'x-tenant-id': TENANT_B }),
    });
    expect(get200.statusCode, get200.body).toBe(200);
    expect(get200.json().request_id).toBe(REQ_A);

    const get404 = await app.inject({
      method: 'GET',
      url: `/v1/consumer/payment-requests/${REQ_A}`,
      headers: gatewayForwardedConsumerHeaders(CONSUMER_B, { 'x-tenant-id': TENANT_A }),
    });
    expect(get404.statusCode).toBe(404);

    const pay404 = await app.inject({
      method: 'POST',
      url: `/v1/consumer/payment-requests/${REQ_A}/payments`,
      headers: {
        ...gatewayForwardedConsumerHeaders(CONSUMER_B, { 'x-tenant-id': TENANT_A }),
        'idempotency-key': 'idem-t091-pr-1',
      },
      payload: { method: 'pix' },
    });
    expect(pay404.statusCode).toBe(404);
  });

  it('buyPackage: consumidor sem tenant_id resolve tenant server-side (201); pacote inexistente dá 404; sem auth dá 401', async () => {
    const { app, seenTenants } = buildApp();

    const r401 = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${PKG_A}/payments`,
      headers: { ...gatewayForwardedConsumerHeaders(null), 'idempotency-key': 'idem-t091-p-0' },
      payload: { method: 'pix' },
    });
    expect(r401.statusCode).toBe(401);

    const r201 = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${PKG_A}/payments`,
      headers: {
        ...gatewayForwardedConsumerHeaders(CONSUMER_A, { 'x-tenant-id': TENANT_B }),
        'idempotency-key': 'idem-t091-p-1',
      },
      payload: { method: 'pix' },
    });
    expect(r201.statusCode, r201.body).toBe(201);
    expect(seenTenants).toContainEqual({ route: 'buyPackage', tenantId: TENANT_A });

    const r404 = await app.inject({
      method: 'POST',
      url: `/v1/consumer/packages/${PKG_UNKNOWN}/payments`,
      headers: {
        ...gatewayForwardedConsumerHeaders(CONSUMER_A),
        'idempotency-key': 'idem-t091-p-2',
      },
      payload: { method: 'pix' },
    });
    expect(r404.statusCode).toBe(404);
  });

  it('tenant_id divergente entre x-tenant-id confiável e actor.tenant_id continua dando 401', async () => {
    const { app } = buildApp();
    const mismatchHeaders = {
      [GATEWAY_TOKEN_HEADER]: GW,
      [TENANT_HEADER]: TENANT_B,
      [ACTOR_HEADER]: encodeActor({
        kind: 'consumer',
        subject_id: CONSUMER_A,
        tenant_id: TENANT_A,
        auth_time: Math.floor(Date.now() / 1000),
        session_id: '01900000-0000-7000-8000-000000000099',
      }),
      [ROLES_HEADER]: 'consumer',
    };

    expect(
      (await app.inject({ method: 'GET', url: `/v1/consumer/payment-requests/${REQ_A}`, headers: mismatchHeaders }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/consumer/appointments/${APPT_A}/payments`,
          headers: { ...mismatchHeaders, 'idempotency-key': 'idem-mismatch-1' },
          payload: { method: 'pix' },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/consumer/packages/${PKG_A}/payments`,
          headers: { ...mismatchHeaders, 'idempotency-key': 'idem-mismatch-2' },
          payload: { method: 'pix' },
        })
      ).statusCode,
    ).toBe(401);
  });
});

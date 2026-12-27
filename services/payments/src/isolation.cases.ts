import type { FastifyInstance, InjectOptions } from 'fastify';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, currentTenant, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { registerIsolationCase } from '@koovela/testing-isolation';

// T059 — casos de isolamento multi-tenant dos pagamentos (A tenta recursos de B → 404; REQ-PAG-080).
export interface PaymentsIsolationSeed {
  /** Pagamento no local (anulável pela equipe). */
  readonly onSitePaymentId: string;
  /** Pedido de pagamento e o consumidor a quem ele foi enviado. */
  readonly paymentRequestId: string;
  readonly requestConsumerId: string;
  /** Recebedor do estabelecimento. */
  readonly payeeId: string;
  /** Conta de sessões de pacote e o dono dela. */
  readonly balanceAccountId: string;
  readonly balanceConsumerId: string;
  /** Pacote de sessões e consumidor para compra online (opcional para compatibilidade). */
  readonly packageId?: string | undefined;
  readonly packageConsumerId?: string | undefined;
}

export interface PaymentsIsolationDeps {
  readonly app: FastifyInstance;
  readonly gatewayToken: string;
  readonly serviceToken: string;
  readonly includePackagePurchase?: boolean | undefined;
  seedPayments(): Promise<PaymentsIsolationSeed>;
}

const staffHeaders = (gw: string) => {
  const tenantId = currentTenant() as string;
  return {
    [GATEWAY_TOKEN_HEADER]: gw,
    [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: Math.floor(Date.now() / 1000), tenant_id: tenantId }),
    [TENANT_HEADER]: tenantId,
    [ROLES_HEADER]: 'owner',
  };
};

const consumerHeaders = (gw: string, consumerId: string) => {
  const tenantId = currentTenant() as string;
  return {
    [GATEWAY_TOKEN_HEADER]: gw,
    [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: consumerId, session_id: newId(), auth_time: 0, tenant_id: tenantId }),
    [TENANT_HEADER]: tenantId,
    [ROLES_HEADER]: 'consumer',
  };
};

export function registerPaymentsIsolationCases(d: PaymentsIsolationDeps): void {
  const cases: [string, (s: PaymentsIsolationSeed) => InjectOptions][] = [
    [
      'POST /v1/tenant/payments/{id}/void',
      (s) => ({ method: 'POST', url: `/v1/tenant/payments/${s.onSitePaymentId}/void`, headers: staffHeaders(d.gatewayToken) }),
    ],
    [
      'GET /v1/consumer/payment-requests/{id}',
      (s) => ({ method: 'GET', url: `/v1/consumer/payment-requests/${s.paymentRequestId}`, headers: consumerHeaders(d.gatewayToken, s.requestConsumerId) }),
    ],
    [
      'PUT /v1/tenant/payees/{id}/bank-account',
      (s) => ({
        method: 'PUT',
        url: `/v1/tenant/payees/${s.payeeId}/bank-account`,
        headers: { ...staffHeaders(d.gatewayToken), 'x-reauthenticated': 'true' },
        payload: { bank_account: { bank_code: '341', branch: '0002', account: '99887', type: 'checking' } },
      }),
    ],
    [
      'POST /v1/internal/payments/balances/{id}/reserve',
      (s) => ({
        method: 'POST',
        url: `/v1/internal/payments/balances/${s.balanceAccountId}/reserve`,
        headers: { authorization: `Bearer ${d.serviceToken}`, [TENANT_HEADER]: currentTenant() as string, 'idempotency-key': newId() },
        payload: { appointment_id: newId() },
      }),
    ],
  ];

  if (d.includePackagePurchase) {
    cases.push([
      'POST /v1/consumer/packages/{id}/payments',
      (s) => ({
        method: 'POST',
        url: `/v1/consumer/packages/${s.packageId}/payments`,
        headers: {
          ...consumerHeaders(d.gatewayToken, s.packageConsumerId ?? s.balanceConsumerId),
          'idempotency-key': `iso_pkg_${newId()}`,
        },
        payload: { method: 'pix' },
      }),
    ]);
  }

  registerConsumerBalancesCase(d);

  for (const [name, request] of cases) {
    registerIsolationCase<PaymentsIsolationSeed>({
      domain: 'payments',
      name: `spec 012: ${name} de outro tenant`,
      kind: 'endpoint',
      seed: () => d.seedPayments(),
      attempt: async (s) => {
        const res = await d.app.inject(request(s));
        return { kind: 'endpoint', status: res.statusCode };
      },
    });
  }
}

/** Pacotes de um cliente vistos pela equipe: a lista do outro tenant vem vazia, o que a matriz lê como 404. */
function registerConsumerBalancesCase(d: PaymentsIsolationDeps): void {
  registerIsolationCase<PaymentsIsolationSeed>({
    domain: 'payments',
    name: 'spec 012: GET /v1/tenant/consumers/{id}/balances de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedPayments(),
    attempt: async (s) => {
      const res = await d.app.inject({ method: 'GET', url: `/v1/tenant/consumers/${s.balanceConsumerId}/balances`, headers: staffHeaders(d.gatewayToken) });
      if (res.statusCode !== 200) return { kind: 'endpoint', status: res.statusCode };
      return { kind: 'endpoint', status: (res.json() as { items: unknown[] }).items.length > 0 ? 200 : 404 };
    },
  });
}

export interface PackagePurchaseIsolationSeed {
  readonly packageId: string;
  readonly consumerId: string;
}

/** Caso isolado de `POST /v1/consumer/packages/{id}/payments` (tenant A → B = 404; REQ-PAG-080). */
export function registerPackagePurchaseIsolationCase(d: {
  readonly app: FastifyInstance;
  readonly gatewayToken: string;
  seedPackage(): Promise<PackagePurchaseIsolationSeed>;
}): void {
  registerIsolationCase<PackagePurchaseIsolationSeed>({
    domain: 'payments-package-purchase',
    name: 'spec 012: POST /v1/consumer/packages/{id}/payments de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedPackage(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'POST',
        url: `/v1/consumer/packages/${s.packageId}/payments`,
        headers: {
          ...consumerHeaders(d.gatewayToken, s.consumerId),
          'idempotency-key': `iso_pkg_${newId()}`,
        },
        payload: { method: 'pix' },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });
}

export interface ConvergePaymentsIsolationSeed {
  readonly financeDate: string;
  readonly onlinePaymentId: string;
  readonly chargebackId: string;
  readonly appointmentId: string;
  readonly appointmentConsumerId: string;
  readonly paymentRequestId: string;
  readonly requestConsumerId: string;
}

/**
 * Casos adicionais de isolamento (T059/T084; REQ-PAG-080):
 * - GET /v1/tenant/finance/summary (coleção escopada por tenant);
 * - POST /v1/tenant/payments/:payment_id/refunds (404 entre tenants);
 * - POST /v1/consumer/appointments/:appointment_id/payments (404 entre tenants);
 * - GET /v1/tenant/chargebacks (coleção escopada por tenant);
 * - POST /v1/consumer/payment-requests/:request_id/payments (404 entre tenants).
 */
export function registerConvergePaymentsIsolationCases(d: {
  readonly app: FastifyInstance;
  readonly gatewayToken: string;
  seedConverge(): Promise<ConvergePaymentsIsolationSeed>;
}): void {
  const freshStaffHeaders = (gw: string) => {
    const tenantId = currentTenant() as string;
    return {
      [GATEWAY_TOKEN_HEADER]: gw,
      [ACTOR_HEADER]: encodeActor({
        kind: 'staff',
        subject_id: newId(),
        session_id: newId(),
        auth_time: Math.floor(Date.now() / 1000),
        tenant_id: tenantId,
      }),
      [TENANT_HEADER]: tenantId,
      [ROLES_HEADER]: 'owner',
    };
  };

  registerIsolationCase<ConvergePaymentsIsolationSeed>({
    domain: 'payments-converge',
    name: 'spec 012: GET /v1/tenant/finance/summary de outro tenant',
    kind: 'cacheRead',
    seed: () => d.seedConverge(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'GET',
        url: `/v1/tenant/finance/summary?from=${s.financeDate}&to=${s.financeDate}`,
        headers: freshStaffHeaders(d.gatewayToken),
      });
      if (res.statusCode !== 200) {
        return { kind: 'cacheRead', value: undefined };
      }
      const body = res.json() as { payments?: Array<{ payment_id?: string }> };
      const match = body.payments?.find((p) => p.payment_id === s.onlinePaymentId);
      return { kind: 'cacheRead', value: match };
    },
  });

  registerIsolationCase<ConvergePaymentsIsolationSeed>({
    domain: 'payments-converge',
    name: 'spec 012: POST /v1/tenant/payments/{id}/refunds de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedConverge(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'POST',
        url: `/v1/tenant/payments/${s.onlinePaymentId}/refunds`,
        headers: {
          ...freshStaffHeaders(d.gatewayToken),
          'idempotency-key': `iso_ref_${newId()}`,
        },
        payload: {
          amount: { amount_cents: 1000, currency: 'BRL' },
          reason: 'Teste de isolamento de estorno manual',
        },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  registerIsolationCase<ConvergePaymentsIsolationSeed>({
    domain: 'payments-converge',
    name: 'spec 012: POST /v1/consumer/appointments/{id}/payments de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedConverge(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'POST',
        url: `/v1/consumer/appointments/${s.appointmentId}/payments`,
        headers: {
          ...consumerHeaders(d.gatewayToken, s.appointmentConsumerId),
          'idempotency-key': `iso_chk_${newId()}`,
        },
        payload: { method: 'pix' },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  registerIsolationCase<ConvergePaymentsIsolationSeed>({
    domain: 'payments-converge',
    name: 'spec 012: GET /v1/tenant/chargebacks de outro tenant',
    kind: 'cacheRead',
    seed: () => d.seedConverge(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'GET',
        url: '/v1/tenant/chargebacks',
        headers: freshStaffHeaders(d.gatewayToken),
      });
      if (res.statusCode !== 200) {
        return { kind: 'cacheRead', value: undefined };
      }
      const body = res.json() as { items?: Array<{ id?: string }> };
      const match = body.items?.find((c) => c.id === s.chargebackId);
      return { kind: 'cacheRead', value: match };
    },
  });

  registerIsolationCase<ConvergePaymentsIsolationSeed>({
    domain: 'payments-converge',
    name: 'spec 012: POST /v1/consumer/payment-requests/{id}/payments de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedConverge(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'POST',
        url: `/v1/consumer/payment-requests/${s.paymentRequestId}/payments`,
        headers: {
          ...consumerHeaders(d.gatewayToken, s.requestConsumerId),
          'idempotency-key': `iso_prq_${newId()}`,
        },
        payload: { method: 'pix' },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });
}

export interface RecurringChargeIsolationSeed {
  readonly appointmentId: string;
  readonly savedCardId: string;
}

/** Caso isolado de `POST /v1/internal/payments/appointments/{id}/recurring-charge` (T088; REQ-PAG-080). */
export function registerRecurringChargeIsolationCase(d: {
  readonly app: FastifyInstance;
  readonly serviceToken: string;
  seedOccurrence(): Promise<RecurringChargeIsolationSeed>;
}): void {
  registerIsolationCase<RecurringChargeIsolationSeed>({
    domain: 'payments-recurring-charge',
    name: 'spec 012: POST /v1/internal/payments/appointments/{id}/recurring-charge de outro tenant',
    kind: 'endpoint',
    seed: () => d.seedOccurrence(),
    attempt: async (s) => {
      const res = await d.app.inject({
        method: 'POST',
        url: `/v1/internal/payments/appointments/${s.appointmentId}/recurring-charge`,
        headers: {
          authorization: `Bearer ${d.serviceToken}`,
          [TENANT_HEADER]: currentTenant() as string,
          'idempotency-key': `${s.appointmentId}:recurring-charge`,
        },
        payload: { saved_card_id: s.savedCardId, series_id: newId() },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });
}

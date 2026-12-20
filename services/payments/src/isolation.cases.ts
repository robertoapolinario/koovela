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
    [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: tenantId }),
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

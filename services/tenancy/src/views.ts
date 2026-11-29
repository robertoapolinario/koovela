import type { ProvisioningStatus, TenantState } from './db.ts';
import type { Actor } from './lifecycle/state-machine.ts';

/** Formas públicas das respostas (packages/contracts/openapi/tenancy.openapi.yaml). */
export interface ProvisioningRequestView {
  readonly request_id: string;
  readonly tenant_id: string;
  readonly status: ProvisioningStatus;
  readonly attempts: number;
}

export interface TenantView {
  readonly tenant_id: string;
  readonly state: TenantState;
  readonly state_reason: string | null;
  readonly synthetic: boolean;
  readonly domain_versions: Readonly<Record<string, number>>;
  readonly pending_failures: number;
  readonly created_at: string;
  readonly last_migrated_at: string | null;
}

export interface ProvisionCommand {
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly synthetic: boolean;
  readonly actor: Actor;
  readonly correlationId: string;
  /** Só em local/test: falhas injetadas no passo de grants (quickstart §2, `--inject-failure N`). */
  readonly injectFailures?: number;
  /** Pedido pela API interna: entra na trilha como `internal.tenancy.provision` (spec 004, T067). */
  readonly audit?: { readonly ip: string; readonly requestId: string };
}

/** Comando de transição pela API interna (TransitionCommand; T061). */
export interface TransitionCommandInput {
  readonly tenantId: string;
  readonly to: 'active' | 'suspended' | 'archived';
  readonly reason: string;
  /** Motivo principal exibido (data-model.md `tenant.state_reason`), ex.: `billing_overdue`. */
  readonly reasonCode: string | null;
  readonly idempotencyKey: string;
  readonly actor: Actor;
  readonly correlationId: string;
  /** Pedido pela API interna: entra na trilha como `internal.tenancy.transition` (spec 004, T067). */
  readonly audit?: { readonly ip: string; readonly requestId: string };
}

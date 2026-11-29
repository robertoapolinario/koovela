import type { Kysely, Transaction } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId, type Envelope, type Topology } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb, TenantState } from '../db.ts';
import { transitionIn, type Actor } from './state-machine.ts';

/**
 * Motivos de suspensão como conjunto (spec 002, T089; data-model.md `tenant_suspension.reason`,
 * `.source`, `.started_at`, `.ended_at`; análise da 021).
 *
 * `suspend(reason, source)` abre um motivo; `reactivate(reason, source)` fecha só o próprio. O tenant
 * fica `suspended` enquanto houver motivo aberto e só volta a `active` quando não sobra nenhum: o
 * pagamento (019, `billing_overdue`) não reativa um tenant que a 021 suspendeu por `fraud`.
 * `tenant.state_reason` mostra o motivo principal (`PRIORITY`). Tudo na mesma transação da
 * transição e do evento (CONST IX), com a linha do tenant travada.
 */
export const SUSPENSION_REASONS = ['billing_overdue', 'fraud', 'version_lag', 'restore', 'manual'] as const;
export type SuspensionReason = (typeof SUSPENSION_REASONS)[number];
/** Ordem do motivo principal exibido. */
export const PRIORITY: readonly SuspensionReason[] = ['fraud', 'billing_overdue', 'version_lag', 'restore', 'manual'];

export const isSuspensionReason = (r: unknown): r is SuspensionReason => (SUSPENSION_REASONS as readonly unknown[]).includes(r);

export interface SuspensionInput {
  readonly tenantId: string;
  readonly reason: SuspensionReason;
  /** Domínio que suspende (CONST 4.4): `tenancy`, `billing`, `backoffice`… */
  readonly source: string;
  readonly actor: Actor;
  /** Motivo da transição, sem PII (data-model.md `tenant_state_transition.reason`). */
  readonly note: string;
  readonly correlationId: string;
}

export type SuspendResult = 'suspended' | 'already_suspended';
export type ReactivateResult = 'active' | 'still_suspended' | 'not_open';

const principal = (reasons: readonly string[]): SuspensionReason | null => PRIORITY.find((p) => reasons.includes(p)) ?? null;

async function lockState(trx: Transaction<TenancyDb>, tenantId: string): Promise<TenantState> {
  const row = await trx.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', uuidToBin(tenantId)).forUpdate().executeTakeFirst();
  if (!row) throw new AppError('tenancy.tenant_not_found', 404, { vars: { tenant_id: tenantId } });
  return row.state;
}

async function openReasons(trx: Transaction<TenancyDb>, tenantId: string): Promise<string[]> {
  const rows = await trx.selectFrom('tenancy_tenant_suspension').select('reason').where('tenant_id', '=', uuidToBin(tenantId)).where('ended_at', 'is', null).execute();
  return rows.map((r) => r.reason);
}

export async function suspendIn(trx: Transaction<TenancyDb>, s: SuspensionInput): Promise<SuspendResult> {
  const state = await lockState(trx, s.tenantId);
  if (state !== 'active' && state !== 'migration_pending' && state !== 'suspended') {
    throw new AppError('tenancy.transition_not_allowed', 409, { vars: { from: state, to: 'suspended' } });
  }
  const open = await openReasons(trx, s.tenantId);
  const alreadyOpen = await trx
    .selectFrom('tenancy_tenant_suspension')
    .select('suspension_id')
    .where('tenant_id', '=', uuidToBin(s.tenantId))
    .where('reason', '=', s.reason)
    .where('source', '=', s.source)
    .where('ended_at', 'is', null)
    .executeTakeFirst();
  if (!alreadyOpen) {
    await trx
      .insertInto('tenancy_tenant_suspension')
      .values({ suspension_id: uuidToBin(newId()), tenant_id: uuidToBin(s.tenantId), reason: s.reason, source: s.source, started_at: new Date(), ended_at: null })
      .execute();
  }
  const main = principal([...open, s.reason]);
  if (state === 'suspended') {
    await trx.updateTable('tenancy_tenant').set({ state_reason: main, updated_at: new Date() }).where('tenant_id', '=', uuidToBin(s.tenantId)).execute();
    return 'already_suspended';
  }
  await transitionIn(trx, { tenantId: s.tenantId, to: 'suspended', actor: s.actor, reason: s.note, correlationId: s.correlationId, stateReason: main });
  return 'suspended';
}

export async function reactivateIn(trx: Transaction<TenancyDb>, s: SuspensionInput): Promise<ReactivateResult> {
  const state = await lockState(trx, s.tenantId);
  const closed = await trx
    .updateTable('tenancy_tenant_suspension')
    .set({ ended_at: new Date() })
    .where('tenant_id', '=', uuidToBin(s.tenantId))
    .where('reason', '=', s.reason)
    .where('source', '=', s.source)
    .where('ended_at', 'is', null)
    .executeTakeFirst();
  const remaining = await openReasons(trx, s.tenantId);
  if (state !== 'suspended') return Number(closed.numUpdatedRows) > 0 ? 'active' : 'not_open';
  if (remaining.length > 0) {
    await trx.updateTable('tenancy_tenant').set({ state_reason: principal(remaining), updated_at: new Date() }).where('tenant_id', '=', uuidToBin(s.tenantId)).execute();
    return Number(closed.numUpdatedRows) > 0 ? 'still_suspended' : 'not_open';
  }
  await transitionIn(trx, { tenantId: s.tenantId, to: 'active', actor: s.actor, reason: s.note, correlationId: s.correlationId, stateReason: null });
  return 'active';
}

export const suspend = (db: Kysely<TenancyDb>, s: SuspensionInput) => db.transaction().execute((trx) => suspendIn(trx, s));
export const reactivate = (db: Kysely<TenancyDb>, s: SuspensionInput) => db.transaction().execute((trx) => reactivateIn(trx, s));

// --- 021: ação de antifraude `suspend_tenant` ------------------------------------------------------

export const FRAUD_EVENTS = ['backoffice.fraud_action.applied.v1', 'backoffice.fraud_action.expired.v1', 'backoffice.fraud_action.reverted.v1'] as const;

export const fraudActionTopology: Topology = {
  exchange: 'backoffice.events',
  queue: 'tenancy.fraud-actions',
  bindings: [...FRAUD_EVENTS],
  dlq: 'tenancy.fraud-actions.dlq',
};

/** Consome `backoffice.fraud_action.changed` (021): `suspend_tenant` abre ou fecha o motivo `fraud`. */
export function fraudActionConsumer() {
  return {
    topology: fraudActionTopology,
    async handle(db: Kysely<TenancyDb>, env: Envelope): Promise<string> {
      const d = env.data as { action_id?: unknown; kind?: unknown; target_kind?: unknown; target_id?: unknown; tenant_id?: unknown };
      const tenantId = typeof d.tenant_id === 'string' ? d.tenant_id : d.target_kind === 'tenant' && typeof d.target_id === 'string' ? d.target_id : undefined;
      if (d.kind !== 'suspend_tenant' || !tenantId) return 'ignored';
      const input: SuspensionInput = {
        tenantId,
        reason: 'fraud',
        source: 'backoffice',
        actor: { type: 'service', id: 'backoffice' },
        note: `ação de antifraude ${String(d.action_id ?? '')}`.trim().slice(0, 500),
        correlationId: env.correlation_id,
      };
      try {
        return env.event_type === 'backoffice.fraud_action.applied.v1' ? await suspend(db, input) : await reactivate(db, input);
      } catch (e) {
        // Tenant arquivado ou ainda em provisionamento: a ação não se aplica; a mensagem é concluída.
        if (e instanceof AppError && (e.code === 'tenancy.transition_not_allowed' || e.code === 'tenancy.tenant_not_found')) return `refused:${e.code}`;
        throw e;
      }
    },
  };
}

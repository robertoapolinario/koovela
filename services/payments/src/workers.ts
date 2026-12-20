import { randomUUID } from 'node:crypto';
import { loadKeys } from '@koovela/platform-config';
import { createLogger } from '@koovela/platform-logger';
import { relayOnce, type Envelope, type Publisher, type Topology } from '@koovela/platform-outbox';
import { FakePaymentProvider, type PaymentProvider } from '@koovela/platform-payments';
import type { DomainJob } from '@koovela/platform-runtime';
import { parseSchemaName } from '@koovela/platform-tenancy';
import { sql, type Kysely } from 'kysely';
import { anonymizeRemovedSavedCards } from './checkout/cards.ts';
import { handlePaymentApproved } from './checkout/on-approved.ts';
import { reconcileUnknownPayments } from './checkout/unknown-state.ts';
import type { SchedulingPort } from './clients/scheduling.ts';
import { handlePolicyFeeChanged } from './fees/execute.ts';
import { handleFraudActionChanged } from './fraud/on-fraud-action.ts';
import { refundAppointmentDepositOnCancel } from './refunds/policy-refund.ts';
import { buildAndPersistSplit } from './split/build.ts';
import { sharedSpaces, type PaymentsSpaces } from './tenant-db.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = Kysely<any>;

const PAYMENTS_DOMAIN = 'payments';
const SCHEDULING_EXCHANGE = 'scheduling.events';
const BACKOFFICE_EXCHANGE = 'backoffice.events';
const AUDIT_EXCHANGE = 'audit.records';
const AUDIT_EVENT = 'audit.record.appended.v1';
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

const workerLog = createLogger({ service: 'payments-workers', level: 'info' });

/**
 * Resolve o provedor PSP para consumidores e jobs de worker. Nunca instancia `FakePaymentProvider`
 * silenciosamente fora de `local`/`test` (segue o padrão seguro de `reconciliationDailyJob`).
 */
export function resolveWorkerProvider(
  factory?: () => PaymentProvider | null,
): PaymentProvider | null {
  if (factory) return factory();
  try {
    const { KOOVELA_ENV } = loadKeys(['KOOVELA_ENV']);
    if (KOOVELA_ENV === 'local' || KOOVELA_ENV === 'test') {
      return new FakePaymentProvider();
    }
  } catch {
    // Missing/invalid KOOVELA_ENV fails closed: never fall back to fake PSP.
  }
  return null;
}

const missingTable = (e: unknown): boolean => {
  if (!e || typeof e !== 'object') return false;
  const code = (e as { code?: unknown }).code;
  return code === 'ER_NO_SUCH_TABLE' || code === 'ER_BAD_DB_ERROR';
};

export async function listPaymentTenantIds(
  db: Db,
  limit = 50,
  offset = 0,
): Promise<string[]> {
  const rows = await sql<{ s: string }>`
    SELECT SCHEMA_NAME AS s
    FROM information_schema.SCHEMATA
    WHERE SCHEMA_NAME LIKE 't\\_%' AND CHAR_LENGTH(SCHEMA_NAME) = 34
    ORDER BY SCHEMA_NAME
    LIMIT ${limit} OFFSET ${offset}
  `.execute(db);
  return rows.rows
    .map((r) => parseSchemaName(r.s))
    .filter((id): id is string => typeof id === 'string');
}

/**
 * Transfere registros legados pendentes de `payments_audit_outbox` para `payments_outbox`
 * na mesma transação, permitindo que `relayOnce` faça a publicação única via `@koovela/platform-outbox`.
 * Os registros novos emitidos por `@koovela/platform-audit` já vão diretamente para `payments_outbox`.
 */
async function drainLegacyAuditOutbox(tenantDb: Db, batch = 100): Promise<number> {
  return tenantDb.transaction().execute(async (trx) => {
    const rows = (await trx
      .selectFrom('payments_audit_outbox')
      .select(['id', 'payload'])
      .where('published_at', 'is', null)
      .orderBy('created_at')
      .limit(batch)
      .forUpdate()
      .skipLocked()
      .execute()) as Array<{ id: string; payload: unknown }>;
    let drained = 0;
    for (const row of rows) {
      const payloadStr = typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload);
      let tenantHeader: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(payloadStr) as { tenant_id?: unknown };
        if (typeof parsed.tenant_id === 'string' && parsed.tenant_id.length > 0) {
          tenantHeader = { 'x-tenant-id': parsed.tenant_id };
        }
      } catch {
        // Keep headers empty if legacy JSON has no tenant_id field.
      }
      await trx
        .insertInto('payments_outbox')
        .ignore()
        .values({
          event_id: randomUUID(),
          event_type: AUDIT_EVENT,
          exchange: AUDIT_EXCHANGE,
          routing_key: AUDIT_EVENT,
          payload: payloadStr,
          headers: JSON.stringify(tenantHeader),
        })
        .execute();
      await trx
        .updateTable('payments_audit_outbox')
        .set({ published_at: new Date() })
        .where('id', '=', row.id)
        .execute();
      drained += 1;
    }
    return drained;
  });
}

/**
 * Relay multi-tenant do `payments` (T070; CONST IX): publica `payments_outbox` (incluindo auditoria)
 * e drena eventual backlog de `payments_audit_outbox` de cada schema `t_<hex32>`.
 */
export function paymentsTenantOutboxRelay(
  opts: {
    readonly spaces?: () => PaymentsSpaces;
    readonly batchTenants?: number;
  } = {},
): (db: Db, publisher: Publisher) => Promise<number> {
  let offset = 0;
  return async (db: Db, publisher: Publisher): Promise<number> => {
    const limit = opts.batchTenants ?? 50;
    const tenantIds = await listPaymentTenantIds(db, limit, offset);
    offset = tenantIds.length < limit ? 0 : offset + limit;
    const spaces = (opts.spaces ?? sharedSpaces)();
    let total = 0;
    for (const id of tenantIds) {
      const tdb = spaces.tenant(id);
      await drainLegacyAuditOutbox(tdb).catch((e) => {
        if (missingTable(e)) return 0;
        throw e;
      });
      total += await relayOnce(tdb, PAYMENTS_DOMAIN, publisher).catch((e) => {
        if (missingTable(e)) return 0;
        throw e;
      });
    }
    return total;
  };
}

export const policyFeeTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: 'payments.policy_fee',
  bindings: [
    'scheduling.policy_fee.changed.v1',
    'scheduling.policy_fee.applied.v1',
    'scheduling.policy_fee.suspended.v1',
    'scheduling.policy_fee.reverted.v1',
    'scheduling.policy_fee.waived.v1',
  ],
  dlq: 'payments.policy_fee.dlq',
};

export function policyFeeConsumer(
  deps: {
    readonly spaces?: () => PaymentsSpaces;
    readonly provider?: () => PaymentProvider | null;
  } = {},
) {
  return {
    topology: policyFeeTopology,
    async handle(platformDb: Db, env: Envelope): Promise<unknown> {
      const tenantId = env.tenant_id;
      if (!tenantId) return 'ignored_no_tenant';
      const provider = resolveWorkerProvider(deps.provider);
      if (!provider) {
        workerLog.warn({ event_type: env.event_type }, 'policyFeeConsumer sem PSP configurado fora de local/test');
        throw new Error('payments.psp_provider_not_configured');
      }
      const spaces = (deps.spaces ?? sharedSpaces)();
      return handlePolicyFeeChanged(
        {
          tenantDb: spaces.tenant(tenantId),
          platformDb,
          provider,
        },
        env,
      );
    },
  };
}

export const appointmentCancelledTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: 'payments.appointment_cancelled',
  bindings: [
    'scheduling.appointment.cancelled_by_consumer.v1',
    'scheduling.appointment.cancelled_by_business.v1',
  ],
  dlq: 'payments.appointment_cancelled.dlq',
};

export function appointmentCancelledConsumer(
  deps: {
    readonly spaces?: () => PaymentsSpaces;
    readonly provider?: () => PaymentProvider | null;
  } = {},
) {
  return {
    topology: appointmentCancelledTopology,
    async handle(_platformDb: Db, env: Envelope): Promise<unknown> {
      const tenantId = env.tenant_id;
      const data = (env.data ?? {}) as Record<string, unknown>;
      const appointmentId = typeof data.appointment_id === 'string' ? data.appointment_id : null;
      if (!tenantId || !appointmentId) return 'ignored';

      const spaces = (deps.spaces ?? sharedSpaces)();

      if (env.event_type === 'scheduling.appointment.cancelled_by_business.v1') {
        const provider = resolveWorkerProvider(deps.provider);
        if (!provider) {
          workerLog.warn(
            { event_type: env.event_type },
            'appointmentCancelledConsumer sem PSP configurado fora de local/test',
          );
          throw new Error('payments.psp_provider_not_configured');
        }
        return refundAppointmentDepositOnCancel(
          { tenantDb: spaces.tenant(tenantId), provider },
          {
            tenantId,
            appointmentId,
            reason: 'business_cancel',
            correlationId: env.correlation_id ?? randomUUID(),
            occurredAt: env.occurred_at ? new Date(env.occurred_at) : new Date(),
          },
        );
      }

      // For consumer cancellations, only refund 100% when the event explicitly signals free cancel;
      // late cancellations with penalties are settled by `scheduling.policy_fee.changed.v1` (010).
      const isFreeCancel =
        data.free_cancel === true ||
        data.within_free_window === true ||
        data.refund_deposit === true ||
        data.fee_applied === false;
      if (!isFreeCancel) {
        return 'deferred_to_policy_fee';
      }

      const provider = resolveWorkerProvider(deps.provider);
      if (!provider) {
        workerLog.warn(
          { event_type: env.event_type },
          'appointmentCancelledConsumer sem PSP configurado fora de local/test',
        );
        throw new Error('payments.psp_provider_not_configured');
      }

      return refundAppointmentDepositOnCancel(
        { tenantDb: spaces.tenant(tenantId), provider },
        {
          tenantId,
          appointmentId,
          reason: 'free_cancel',
          correlationId: env.correlation_id ?? randomUUID(),
          occurredAt: env.occurred_at ? new Date(env.occurred_at) : new Date(),
        },
      );
    },
  };
}

export const fraudActionTopology: Topology = {
  exchange: BACKOFFICE_EXCHANGE,
  queue: 'payments.fraud_actions',
  bindings: [
    'backoffice.fraud_action.changed.v1',
    'backoffice.fraud_action.applied.v1',
    'backoffice.fraud_action.expired.v1',
    'backoffice.fraud_action.reverted.v1',
  ],
  dlq: 'payments.fraud_actions.dlq',
};

export function fraudActionConsumer(
  deps: {
    readonly spaces?: () => PaymentsSpaces;
  } = {},
) {
  return {
    topology: fraudActionTopology,
    async handle(platformDb: Db, env: Envelope): Promise<unknown> {
      const data = (env.data ?? {}) as Record<string, unknown>;
      const rawType = typeof data.action_type === 'string' ? data.action_type : data.kind;
      if (rawType !== 'hold_payouts' && rawType !== 'block_payment_method') {
        return 'ignored';
      }

      const rawStatus =
        typeof data.status === 'string'
          ? data.status
          : env.event_type === 'backoffice.fraud_action.applied.v1'
            ? 'active'
            : env.event_type === 'backoffice.fraud_action.reverted.v1'
              ? 'reverted'
              : env.event_type === 'backoffice.fraud_action.expired.v1'
                ? 'expired'
                : undefined;
      const targetId = typeof data.target_id === 'string' ? data.target_id : null;
      const actionId = typeof data.action_id === 'string' ? data.action_id : env.event_id;
      if (!rawStatus || !targetId || !actionId) {
        return 'ignored';
      }

      const tenantId =
        env.tenant_id ?? (typeof data.tenant_id === 'string' ? data.tenant_id : undefined);
      const spaces = (deps.spaces ?? sharedSpaces)();

      return handleFraudActionChanged(
        {
          ...(tenantId ? { tenantDb: spaces.tenant(tenantId) } : {}),
          platformDb,
        },
        {
          action_id: actionId,
          action_type: rawType,
          status: rawStatus === 'applied' ? 'active' : rawStatus,
          target_id: targetId,
          ...(typeof data.previous_payee_state === 'string'
            ? { previous_payee_state: data.previous_payee_state }
            : {}),
          ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
          occurred_at: env.occurred_at,
        },
      );
    },
  };
}

/**
 * Job periódico no `workers` para reconciliar pagamentos em estado `unknown` (T066/T070).
 */
export function reconcileUnknownPaymentsJob(
  opts: {
    readonly spaces?: () => PaymentsSpaces;
    readonly provider?: () => PaymentProvider | null;
    readonly scheduling?: () => SchedulingPort | undefined;
    readonly now?: () => Date;
  } = {},
): DomainJob {
  return {
    name: 'payments-reconcile-unknown',
    everyMs: MINUTE_MS,
    run: async (db) => {
      const provider = resolveWorkerProvider(opts.provider);
      if (!provider) {
        workerLog.warn({}, 'reconcileUnknownPaymentsJob ignorado: PSP não configurado fora de local/test');
        return 0;
      }
      const tenantIds = await listPaymentTenantIds(db, 200, 0);
      const spaces = (opts.spaces ?? sharedSpaces)();
      const scheduling = opts.scheduling ? opts.scheduling() : undefined;
      const now = opts.now ? opts.now() : new Date();
      let resolvedTotal = 0;

      for (const tenantId of tenantIds) {
        const tenantDb = spaces.tenant(tenantId);
        try {
          const res = await reconcileUnknownPayments(
            {
              tenantDb,
              provider,
              tenantId,
              onApproved: (approvedInput) =>
                handlePaymentApproved(
                  {
                    tenantDb,
                    provider,
                    buildAndPersistSplit,
                    ...(scheduling
                      ? {
                          isAppointmentExpired: async (appointmentId) => {
                            try {
                              const ctx = await scheduling.getPaymentContext(tenantId, appointmentId);
                              return ctx?.state === 'EXPIRADO';
                            } catch {
                              return false;
                            }
                          },
                        }
                      : {}),
                  },
                  approvedInput,
                ),
              onAlert: (alert) => {
                workerLog.warn(
                  {
                    tenant_id: alert.tenantId,
                    payment_id: alert.paymentId,
                    appointment_id: alert.appointmentId,
                    elapsed_ms: alert.elapsedMs,
                  },
                  'pagamento preso em estado unknown acima do limite',
                );
              },
            },
            { now },
          );
          resolvedTotal += res.resolved;
        } catch (e) {
          if (!missingTable(e)) throw e;
        }
      }
      return resolvedTotal;
    },
  };
}

/**
 * Job diário de anonimização de cartões salvos removidos há >= 30 dias (CONST IV / data-model.md).
 */
export function savedCardsAnonymizeJob(opts: { readonly now?: () => Date } = {}): DomainJob {
  return {
    name: 'payments-saved-cards-anonymize',
    everyMs: DAY_MS,
    run: async (platformDb) => {
      const now = opts.now ? opts.now() : new Date();
      try {
        return await anonymizeRemovedSavedCards(platformDb, now);
      } catch (e) {
        if (missingTable(e)) return 0;
        throw e;
      }
    },
  };
}

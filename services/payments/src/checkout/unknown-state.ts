import { randomUUID } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import {
  PspTimeoutError,
  PspUnavailableError,
  type PaymentProvider,
} from '@koovela/platform-payments';
import type { Kysely } from 'kysely';
import { markPaymentRequestPaidForPayment } from './on-approved.ts';
import { appointmentOf, forAppointment } from './payment-appointment.ts';

export const DEFAULT_UNKNOWN_ALERT_THRESHOLD_MS = 15 * 60_000;

export interface PspCircuitBreakerOptions {
  readonly failureThreshold?: number;
  readonly cooldownMs?: number;
  readonly now?: () => Date;
}

/**
 * Circuit breaker for PSP outage protection (T066).
 * When open, fails fast with 503 `payments.psp_unavailable` carrying `on_site_fallback_allowed`.
 */
export class PspCircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly nowFn: () => Date;
  private consecutiveFailures = 0;
  private openedAtMs: number | null = null;

  constructor(options: PspCircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 3;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.nowFn = options.now ?? (() => new Date());
  }

  isOpen(now: Date = this.nowFn()): boolean {
    if (this.openedAtMs === null) return false;
    return now.getTime() - this.openedAtMs < this.cooldownMs;
  }

  getConsecutiveFailures(): number {
    return this.consecutiveFailures;
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
  }

  recordFailure(now: Date = this.nowFn()): void {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.openedAtMs = now.getTime();
    }
  }

  assertAvailable(onSiteFallbackAllowed: boolean, now: Date = this.nowFn()): void {
    if (this.isOpen(now)) {
      throw new AppError('payments.psp_unavailable', 503, {
        vars: { on_site_fallback_allowed: onSiteFallbackAllowed },
      });
    }
  }

  reset(): void {
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
  }
}

export async function hasUnknownPaymentForAppointment(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  appointmentId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom('payments_payment')
    .select(['id'])
    .where(forAppointment(appointmentId))
    .where('state', '=', 'unknown')
    .limit(1)
    .executeTakeFirst();
  return Boolean(row);
}

export interface UnknownPaymentAlert {
  readonly tenantId: string;
  readonly paymentId: string;
  readonly appointmentId: string;
  readonly unknownSince: Date;
  readonly elapsedMs: number;
}

export interface ReconcileUnknownPaymentsDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: Kysely<any>;
  readonly provider: PaymentProvider;
  readonly tenantId: string;
  readonly onApproved?: (input: {
    readonly tenantId: string;
    readonly paymentId: string;
    readonly pspPaymentRef: string;
    readonly pspFeeCents: bigint;
    readonly occurredAt: Date;
    readonly correlationId: string;
  }) => Promise<unknown>;
  readonly onRefused?: (paymentId: string) => Promise<void> | void;
  readonly onAlert?: (alert: UnknownPaymentAlert) => Promise<void> | void;
}

export interface ReconcileUnknownPaymentsOptions {
  readonly now?: Date;
  readonly alertThresholdMs?: number;
  readonly correlationId?: string;
  readonly limit?: number;
}

/**
 * Worker job that polls the PSP for payments stuck in `unknown` state (T066):
 * - Resolves terminal `approved` / `refused` / `expired` without double-charging.
 * - Emits an operational alert when a payment remains `unknown` for > 15 minutes.
 */
export async function reconcileUnknownPayments(
  deps: ReconcileUnknownPaymentsDeps,
  opts: ReconcileUnknownPaymentsOptions = {},
): Promise<{ readonly resolved: number; readonly alerted: number }> {
  const now = opts.now ?? new Date();
  const alertThresholdMs = opts.alertThresholdMs ?? DEFAULT_UNKNOWN_ALERT_THRESHOLD_MS;
  const correlationId = opts.correlationId ?? randomUUID();
  const limit = opts.limit ?? 50;

  const rows = await deps.tenantDb
    .selectFrom('payments_payment')
    .select([
      'id',
      'appointment_id',
      'appointment_ref',
      'kind',
      'psp_payment_ref',
      'idempotency_key',
      'unknown_since',
      'created_at',
    ])
    .where('state', '=', 'unknown')
    .orderBy('unknown_since', 'asc')
    .limit(limit)
    .execute();

  let resolved = 0;
  let alerted = 0;

  for (const row of rows) {
    const paymentId = String(row.id);
    const appointmentId = appointmentOf(row);
    const pspPaymentRef = row.psp_payment_ref ? String(row.psp_payment_ref) : null;
    const idempotencyKey = row.idempotency_key ? String(row.idempotency_key) : null;
    const unknownSince = row.unknown_since ? new Date(row.unknown_since) : new Date(row.created_at);

    let terminalHandled = false;

    if (pspPaymentRef || (idempotencyKey && deps.provider.getPaymentStatusByIdempotencyKey)) {
      try {
        const statusRes = pspPaymentRef
          ? await deps.provider.getPaymentStatus(pspPaymentRef)
          : await deps.provider.getPaymentStatusByIdempotencyKey!(idempotencyKey!);
        if (!statusRes) {
          // PSP has no record yet for this idempotency key; keep unknown and check alert threshold.
        } else {
          const resolvedRef = statusRes.pspPaymentRef;
          if (!pspPaymentRef && resolvedRef) {
            await deps.tenantDb
              .updateTable('payments_payment')
              .set({ psp_payment_ref: resolvedRef })
              .where('id', '=', paymentId)
              .where('psp_payment_ref', 'is', null)
              .execute();
          }
          if (statusRes.status === 'approved') {
            if (deps.onApproved) {
              await deps.onApproved({
                tenantId: deps.tenantId,
                paymentId,
                pspPaymentRef: resolvedRef,
                pspFeeCents: statusRes.pspFeeCents?.cents ?? 0n,
                occurredAt: statusRes.occurredAt,
                correlationId,
              });
            } else {
              await deps.tenantDb
                .updateTable('payments_payment')
                .set({
                  state: 'approved',
                  psp_payment_ref: resolvedRef,
                  psp_fee_cents: (statusRes.pspFeeCents?.cents ?? 0n).toString(),
                  last_psp_event_at: statusRes.occurredAt,
                  unknown_since: null,
                })
                .where('id', '=', paymentId)
                .where('state', '=', 'unknown')
                .execute();
              const kind = String(row.kind ?? '');
              if (kind === 'remainder' || kind === 'difference') {
                await markPaymentRequestPaidForPayment(deps.tenantDb, paymentId, statusRes.occurredAt);
              }
            }
            resolved += 1;
            terminalHandled = true;
          } else if (statusRes.status === 'refused' || statusRes.status === 'expired') {
            await deps.tenantDb
              .updateTable('payments_payment')
              .set({
                state: statusRes.status,
                psp_payment_ref: resolvedRef,
                last_psp_event_at: statusRes.occurredAt,
                unknown_since: null,
              })
              .where('id', '=', paymentId)
              .where('state', '=', 'unknown')
              .execute();
            if (statusRes.status === 'refused') {
              await deps.onRefused?.(paymentId);
            }
            resolved += 1;
            terminalHandled = true;
          }
        }
      } catch (err) {
        if (!(err instanceof PspTimeoutError) && !(err instanceof PspUnavailableError)) {
          // Unknown PSP ref or transient lookup failure: remain unknown and check alert threshold.
        }
      }
    }

    if (!terminalHandled) {
      const elapsedMs = now.getTime() - unknownSince.getTime();
      if (elapsedMs > alertThresholdMs) {
        alerted += 1;
        await deps.onAlert?.({
          tenantId: deps.tenantId,
          paymentId,
          appointmentId,
          unknownSince,
          elapsedMs,
        });
      }
    }
  }

  return { resolved, alerted };
}

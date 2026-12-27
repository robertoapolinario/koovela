import { randomUUID } from 'node:crypto';
import type { PaymentProvider, WebhookEvent } from '@koovela/platform-payments';
import { AppError } from '@koovela/platform-errors';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { handlePaymentApproved, type OnApprovedDeps, type SplitContextInput } from '../checkout/on-approved.ts';
import {
  handleChargebackWebhookEvent,
  type ChargebackDeps,
  type ChargebackWebhookEventType,
} from '../chargebacks/chargebacks.ts';
import { applyPayeeWebhookState, type PayeeState } from '../payees/payees.ts';
import { handleRefundWebhookEvent, type RefundWebhookEventType } from '../refunds/settle.ts';
import { InvalidWebhookSignatureError, receivePspWebhook, type WebhookEventStore } from '../webhooks/receiver.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TERMINAL_PAYMENT_STATES = new Set([
  'approved',
  'refunded',
  'partially_refunded',
  'expired',
  'voided',
  'charged_back',
]);

export class OutOfOrderWebhookError extends Error {
  public readonly eventType: string;
  public readonly pspEventId: string;

  constructor(eventType: string, pspEventId: string, detail: string) {
    super(`Out-of-order PSP webhook "${eventType}" (${pspEventId}): ${detail}`);
    this.name = 'OutOfOrderWebhookError';
    this.eventType = eventType;
    this.pspEventId = pspEventId;
  }
}

export interface PaymentWebhookHandlerDeps extends OnApprovedDeps {
  readonly resolveTenantId: (event: WebhookEvent) => string;
  readonly resolveSplitInput?: (
    event: WebhookEvent,
  ) => Promise<SplitContextInput | undefined> | SplitContextInput | undefined;
  readonly gatherEvidence?: ChargebackDeps['gatherEvidence'];
  readonly onChargebackOpened?: ChargebackDeps['onChargebackOpened'];
}

async function applyTerminalNonApprovedState(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  pspPaymentRef: string,
  targetState: 'refused' | 'expired',
  occurredAt: Date,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom('payments_payment')
      .select(['id', 'state', 'last_psp_event_at'])
      .where('psp_payment_ref', '=', pspPaymentRef)
      .forUpdate()
      .executeTakeFirst();

    if (!row) return;
    if (TERMINAL_PAYMENT_STATES.has(String(row.state))) return;
    if (row.last_psp_event_at && new Date(row.last_psp_event_at).getTime() > occurredAt.getTime()) {
      return;
    }

    await trx
      .updateTable('payments_payment')
      .set({
        state: targetState,
        last_psp_event_at: occurredAt,
        unknown_since: null,
      })
      .where('id', '=', row.id)
      .execute();
  });
}

export function createPaymentWebhookEventHandler(
  deps: PaymentWebhookHandlerDeps,
): (event: WebhookEvent) => Promise<void> {
  return async (event: WebhookEvent): Promise<void> => {
    const tenantId = deps.resolveTenantId(event);
    const rawCorr = event.payload.correlationId;
    const correlationId =
      typeof rawCorr === 'string' && UUID_RE.test(rawCorr.trim()) ? rawCorr.trim() : randomUUID();

    if (event.type === 'payment.approved') {
      const pspPaymentRef =
        typeof event.payload.pspPaymentRef === 'string' ? event.payload.pspPaymentRef : undefined;
      const paymentId =
        typeof event.payload.paymentId === 'string' ? event.payload.paymentId : undefined;
      const rawFee = event.payload.pspFeeCents ?? event.payload.psp_fee_cents;
      const pspFeeCents =
        typeof rawFee === 'bigint'
          ? rawFee
          : typeof rawFee === 'number' || typeof rawFee === 'string'
            ? BigInt(rawFee)
            : 0n;
      const splitInput = deps.resolveSplitInput ? await deps.resolveSplitInput(event) : undefined;

      await handlePaymentApproved(deps, {
        tenantId,
        ...(paymentId ? { paymentId } : {}),
        ...(pspPaymentRef ? { pspPaymentRef } : {}),
        pspFeeCents,
        occurredAt: event.occurredAt,
        correlationId,
        ...(splitInput ? { splitInput } : {}),
      });
      return;
    }

    if (event.type === 'payment.refused' || event.type === 'payment.failed') {
      const pspPaymentRef =
        typeof event.payload.pspPaymentRef === 'string' ? event.payload.pspPaymentRef : null;
      if (pspPaymentRef) {
        await applyTerminalNonApprovedState(deps.tenantDb, pspPaymentRef, 'refused', event.occurredAt);
      }
      return;
    }

    if (event.type === 'payment.expired') {
      const pspPaymentRef =
        typeof event.payload.pspPaymentRef === 'string' ? event.payload.pspPaymentRef : null;
      if (pspPaymentRef) {
        await applyTerminalNonApprovedState(deps.tenantDb, pspPaymentRef, 'expired', event.occurredAt);
      }
      return;
    }

    if (event.type === 'refund.settled' || event.type === 'refund.failed') {
      await handleRefundWebhookEvent(
        {
          tenantDb: deps.tenantDb,
          ...(deps.persistJournalEntry ? { persistJournalEntry: deps.persistJournalEntry } : {}),
        },
        {
          tenantId,
          eventType: event.type as RefundWebhookEventType,
          occurredAt: event.occurredAt,
          correlationId,
          payload: event.payload,
        },
      );
      return;
    }

    if (
      event.type === 'chargeback.opened' ||
      event.type === 'chargeback.won' ||
      event.type === 'chargeback.lost'
    ) {
      const res = await handleChargebackWebhookEvent(
        {
          tenantDb: deps.tenantDb,
          ...(deps.persistJournalEntry ? { persistJournalEntry: deps.persistJournalEntry } : {}),
          ...(deps.gatherEvidence ? { gatherEvidence: deps.gatherEvidence } : {}),
          ...(deps.onChargebackOpened ? { onChargebackOpened: deps.onChargebackOpened } : {}),
        },
        {
          tenantId,
          eventType: event.type as ChargebackWebhookEventType,
          occurredAt: event.occurredAt,
          correlationId,
          payload: event.payload,
        },
      );

      if (
        (event.type === 'chargeback.won' || event.type === 'chargeback.lost') &&
        res.outcome === 'not_found'
      ) {
        throw new OutOfOrderWebhookError(
          event.type,
          event.pspEventId,
          'chargeback.opened has not been persisted yet',
        );
      }
      return;
    }

    if (event.type.startsWith('payee.')) {
      const pspRecipientRef =
        typeof event.payload.pspRecipientRef === 'string' ? event.payload.pspRecipientRef : null;
      const suffix = event.type.slice('payee.'.length) as PayeeState;
      const validStates: readonly PayeeState[] = ['under_review', 'active', 'rejected', 'blocked'];
      if (pspRecipientRef && validStates.includes(suffix)) {
        const rejectReason =
          typeof event.payload.rejectReason === 'string' ? event.payload.rejectReason : null;
        await applyPayeeWebhookState(deps.tenantDb, {
          tenantId,
          pspRecipientRef,
          state: suffix,
          rejectReason,
          correlationId,
          releasePendingSplits: true,
        });
      }
    }
  };
}

export function registerWebhookRoutes(
  app: FastifyInstance,
  opts: {
    readonly provider: PaymentProvider;
    readonly store: WebhookEventStore;
    readonly storeForEvent?: (event: WebhookEvent) => Promise<WebhookEventStore>;
    readonly webhookSecret: () => string;
    readonly onEvent?: (event: WebhookEvent) => Promise<void>;
  },
): void {
  app.post('/v1/webhooks/psp/:provider', async (req) => {
    // Sem segredo configurado, qualquer um assinaria com a chave vazia e aprovaria um pagamento.
    const secret = opts.webhookSecret();
    if (!secret) throw new AppError('payments.webhook_signature_invalid', 401);
    const p = z.object({ provider: z.string().min(1) }).parse(req.params);
    const sig = typeof req.headers['x-psp-signature'] === 'string' ? req.headers['x-psp-signature'] : '';
    const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});

    try {
      const result = await receivePspWebhook({
        provider: opts.provider,
        store: opts.store,
        ...(opts.storeForEvent ? { storeForEvent: opts.storeForEvent } : {}),
        rawBody,
        signature: sig,
        secret,
        onEvent: opts.onEvent ?? (async () => {}),
      });
      return { ok: true, provider: p.provider, ...result };
    } catch (err) {
      if (err instanceof InvalidWebhookSignatureError) {
        throw new AppError('payments.webhook_signature_invalid', 401);
      }
      throw err;
    }
  });
}

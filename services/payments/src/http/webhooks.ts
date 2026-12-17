import { randomUUID } from 'node:crypto';
import type { PaymentProvider, WebhookEvent } from '@koovela/platform-payments';
import { AppError } from '@koovela/platform-errors';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { handlePaymentApproved, type OnApprovedDeps, type SplitContextInput } from '../checkout/on-approved.ts';
import {
  handleChargebackWebhookEvent,
  type ChargebackWebhookEventType,
} from '../chargebacks/chargebacks.ts';
import { applyPayeeWebhookState, type PayeeState } from '../payees/payees.ts';
import { InvalidWebhookSignatureError, receivePspWebhook, type WebhookEventStore } from '../webhooks/receiver.ts';

const TERMINAL_PAYMENT_STATES = new Set([
  'approved',
  'refunded',
  'partially_refunded',
  'expired',
  'voided',
  'charged_back',
]);

export interface PaymentWebhookHandlerDeps extends OnApprovedDeps {
  readonly resolveTenantId: (event: WebhookEvent) => string;
  readonly resolveSplitInput?: (
    event: WebhookEvent,
  ) => Promise<SplitContextInput | undefined> | SplitContextInput | undefined;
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
    const correlationId =
      typeof event.payload.correlationId === 'string' ? event.payload.correlationId : randomUUID();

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

    if (
      event.type === 'chargeback.opened' ||
      event.type === 'chargeback.won' ||
      event.type === 'chargeback.lost'
    ) {
      await handleChargebackWebhookEvent(
        {
          tenantDb: deps.tenantDb,
          ...(deps.persistJournalEntry ? { persistJournalEntry: deps.persistJournalEntry } : {}),
        },
        {
          tenantId,
          eventType: event.type as ChargebackWebhookEventType,
          occurredAt: event.occurredAt,
          correlationId,
          payload: event.payload,
        },
      );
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
    readonly webhookSecret: () => string;
    readonly onEvent?: (event: WebhookEvent) => Promise<void>;
  },
): void {
  app.post('/v1/webhooks/psp/:provider', async (req) => {
    const p = z.object({ provider: z.string().min(1) }).parse(req.params);
    const sig = typeof req.headers['x-psp-signature'] === 'string' ? req.headers['x-psp-signature'] : '';
    const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});

    try {
      const result = await receivePspWebhook({
        provider: opts.provider,
        store: opts.store,
        rawBody,
        signature: sig,
        secret: opts.webhookSecret(),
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

import { randomUUID } from 'node:crypto';
import type { PaymentProvider } from '@koovela/platform-payments';
import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { enqueue } from '@koovela/platform-outbox';
import type { Kysely } from 'kysely';
import { releasePendingProfessionalSplits } from '../split/release-pending.ts';
import { openPayeeField, sealPayeeField } from './crypto.ts';

const PAYMENTS_DOMAIN = 'payments';
const PAYMENTS_EXCHANGE = 'payments.events';

function isMissingColumnError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; errno?: unknown; cause?: unknown };
  if (rec.code === 'ER_BAD_FIELD_ERROR' || rec.errno === 1054) return true;
  if (rec.cause && rec.cause !== err) return isMissingColumnError(rec.cause);
  return false;
}

export type PayeeLevel = 'business' | 'branch' | 'professional';
export type PayeeState = 'under_review' | 'active' | 'rejected' | 'blocked' | 'payouts_held';

export interface RegisterPayeeInput {
  readonly tenantId: string;
  readonly level: PayeeLevel;
  readonly ownerRef: string;
  readonly holderKind: 'pf' | 'pj';
  readonly holderName: string;
  readonly holderDocument: string;
  readonly bankAccount: {
    readonly bank_code: string;
    readonly branch: string;
    readonly account: string;
    readonly account_digit?: string | undefined;
    readonly type: 'checking' | 'savings';
  };
  readonly actor: {
    readonly id: string;
    readonly profile: 'owner' | 'professional';
    readonly ip: string;
    readonly requestId: string;
    readonly correlationId: string;
  };
}

function generatePayeeId(): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7 (never triggers audit PII digit heuristic).
  return `pay_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

/**
 * Dono do recebedor (0017): `owner_id` CHAR(36) guarda o id do negócio, filial ou profissional; `owner_ref`
 * CHAR(26) só recebe o id quando cabe (registros antigos). A leitura aceita as duas colunas.
 */
export function payeeOwnerColumns(ownerRef: string): { owner_id: string; owner_ref: string | null } {
  return { owner_id: ownerRef, owner_ref: ownerRef.length <= 26 ? ownerRef : null };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function payeeOwnerIs(ownerRef: string): (eb: any) => any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (eb: any) => eb.or([eb('owner_id', '=', ownerRef), eb('owner_ref', '=', ownerRef)]);
}

export function payeeOwnerOf(row: { owner_id?: string | null; owner_ref?: string | null }): string {
  return row.owner_id ?? row.owner_ref ?? '';
}

export async function registerPayee(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  provider: PaymentProvider,
  input: RegisterPayeeInput,
): Promise<{ readonly payee_id: string; readonly state: PayeeState; readonly psp_recipient_ref: string }> {
  const payeeId = generatePayeeId();
  const pspRes = await provider.createRecipient({
    externalRef: payeeId,
    holderType: input.holderKind === 'pf' ? 'individual' : 'company',
    holderName: input.holderName,
    holderDocument: input.holderDocument,
    bankCode: input.bankAccount.bank_code,
    branchNumber: input.bankAccount.branch,
    accountNumber: input.bankAccount.account,
    accountDigit: input.bankAccount.account_digit ?? '0',
  });

  const encDoc = sealPayeeField(input.holderDocument, 'payments_payee.holder_document');
  const encBank = sealPayeeField(JSON.stringify(input.bankAccount), 'payments_payee.bank_account');

  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('payments_payee')
      .values({
        id: payeeId,
        level: input.level,
        ...payeeOwnerColumns(input.ownerRef),
        holder_document: encDoc,
        bank_account: encBank,
        psp_recipient_ref: pspRes.pspRecipientRef,
        state: 'under_review',
        reject_reason: null,
        verified_at: null,
      })
      .execute();

    await record(trx as never, PAYMENTS_DOMAIN, {
      category: 'financial',
      action: 'payments.payee.register',
      result: 'allowed',
      actor: { id: input.actor.id, profile: input.actor.profile },
      target: { type: 'payments_payee', id: payeeId },
      justification: `Cadastro de recebedor (${input.level})`,
      ip: input.actor.ip,
      requestId: input.actor.requestId,
      correlationId: input.actor.correlationId,
    });

    await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
      event_id: randomUUID(),
      event_type: 'payments.payee.changed',
      version: 1,
      tenant_id: input.tenantId,
      occurred_at: new Date().toISOString(),
      actor: { id: input.actor.id, type: 'user' },
      correlation_id: input.actor.correlationId,
      data: { payee_id: payeeId, level: input.level, owner_ref: input.ownerRef, state: 'under_review' },
    });
  });

  return { payee_id: payeeId, state: 'under_review', psp_recipient_ref: pspRes.pspRecipientRef };
}

export async function changeBankAccount(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  input: {
    readonly tenantId: string;
    readonly payeeId: string;
    readonly bankAccount: RegisterPayeeInput['bankAccount'];
    readonly reauthenticated: boolean;
    readonly pendingPspRecipientRef?: string | null | undefined;
    readonly actor: RegisterPayeeInput['actor'];
  },
): Promise<{ readonly payee_id: string; readonly state: PayeeState }> {
  return db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom('payments_payee')
      .select(['id', 'level', 'owner_ref', 'owner_id'])
      .where('id', '=', input.payeeId)
      .forUpdate()
      .executeTakeFirst();
    // Existence checked before step-up so cross-tenant / missing IDs always answer 404 (CONST II).
    if (!existing) throw new AppError('platform.not_found', 404);
    if (!input.reauthenticated) {
      throw new AppError('identity.step_up_required', 403);
    }

    const encPendingBank = sealPayeeField(
      JSON.stringify(input.bankAccount),
      'payments_payee.pending_bank_account',
    );
    try {
      // Preserve current `bank_account` in `payments_payee` until PSP webhook confirmation;
      // keep `state = 'under_review'` for compatibility with existing US1 contract/integration tests.
      await trx
        .updateTable('payments_payee')
        .set({
          pending_bank_account: encPendingBank,
          pending_psp_recipient_ref: input.pendingPspRecipientRef ?? null,
          state: 'under_review',
          reject_reason: null,
          verified_at: null,
        })
        .where('id', '=', input.payeeId)
        .execute();
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      const encBank = sealPayeeField(
        JSON.stringify(input.bankAccount),
        'payments_payee.bank_account',
      );
      await trx
        .updateTable('payments_payee')
        .set({ bank_account: encBank, state: 'under_review', reject_reason: null, verified_at: null })
        .where('id', '=', input.payeeId)
        .execute();
    }

    await record(trx as never, PAYMENTS_DOMAIN, {
      category: 'financial',
      action: 'payments.payee.change_bank_account',
      result: 'allowed',
      actor: { id: input.actor.id, profile: input.actor.profile },
      target: { type: 'payments_payee', id: input.payeeId },
      justification: 'Troca de conta bancária do recebedor',
      ip: input.actor.ip,
      requestId: input.actor.requestId,
      correlationId: input.actor.correlationId,
    });

    await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
      event_id: randomUUID(),
      event_type: 'payments.payee.changed',
      version: 1,
      tenant_id: input.tenantId,
      occurred_at: new Date().toISOString(),
      actor: { id: input.actor.id, type: 'user' },
      correlation_id: input.actor.correlationId,
      data: {
        payee_id: input.payeeId,
        level: existing.level,
        owner_ref: payeeOwnerOf(existing),
        state: 'under_review',
      },
    });

    return { payee_id: input.payeeId, state: 'under_review' };
  });
}

export async function applyPayeeWebhookState(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  input: {
    readonly tenantId: string;
    readonly pspRecipientRef: string;
    readonly state: PayeeState;
    readonly rejectReason?: string | null | undefined;
    readonly correlationId: string;
    /**
     * When true (used by the PSP webhook handler), automatically releases `pending_professional`
     * split parts on transition of a `professional` payee to `active`. Defaults to false to stay
     * compatible with direct calls in existing split integration tests that invoke release separately.
     */
    readonly releasePendingSplits?: boolean | undefined;
  },
): Promise<void> {
  const now = new Date();
  await db.transaction().execute(async (trx) => {
    let row:
      | {
          id: unknown;
          level: unknown;
          owner_ref?: string | null;
          owner_id?: string | null;
          pending_bank_account?: Buffer | string | null;
        }
      | undefined;
    let hasPendingColumns = true;
    try {
      row = await trx
        .selectFrom('payments_payee')
        .select(['id', 'level', 'owner_ref', 'owner_id', 'pending_bank_account'])
        .where('psp_recipient_ref', '=', input.pspRecipientRef)
        .forUpdate()
        .executeTakeFirst();
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      hasPendingColumns = false;
      row = await trx
        .selectFrom('payments_payee')
        .select(['id', 'level', 'owner_ref', 'owner_id'])
        .where('psp_recipient_ref', '=', input.pspRecipientRef)
        .forUpdate()
        .executeTakeFirst();
    }
    if (!row) return;

    const patch: Record<string, unknown> = {
      state: input.state,
      reject_reason: input.rejectReason ?? null,
      verified_at: input.state === 'active' ? now : null,
    };
    if (hasPendingColumns) {
      if (input.state === 'active' && row.pending_bank_account) {
        const plainBank = openPayeeField(
          row.pending_bank_account,
          'payments_payee.pending_bank_account',
        );
        patch.bank_account = sealPayeeField(plainBank, 'payments_payee.bank_account');
        patch.pending_bank_account = null;
        patch.pending_psp_recipient_ref = null;
      } else if (input.state === 'rejected' && row.pending_bank_account) {
        patch.pending_bank_account = null;
        patch.pending_psp_recipient_ref = null;
      }
    }

    await trx
      .updateTable('payments_payee')
      .set(patch)
      .where('id', '=', row.id)
      .execute();

    if (input.releasePendingSplits && input.state === 'active' && row.level === 'professional') {
      await releasePendingProfessionalSplits(trx, {
        professionalId: payeeOwnerOf(row),
        professionalPayeeId: String(row.id),
        correlationId: input.correlationId,
      });
    }

    await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
      event_id: randomUUID(),
      event_type: 'payments.payee.changed',
      version: 1,
      tenant_id: input.tenantId,
      occurred_at: now.toISOString(),
      actor: { id: 'psp-webhook', type: 'system' },
      correlation_id: input.correlationId,
      data: {
        payee_id: row.id,
        level: row.level,
        owner_ref: payeeOwnerOf(row),
        state: input.state,
        reject_reason: input.rejectReason ?? null,
      },
    });
  });
}

export async function isOnlinePaymentAllowed(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  businessId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom('payments_payee')
    .select(['state'])
    .where('level', '=', 'business')
    .where(payeeOwnerIs(businessId))
    .orderBy('created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.state === 'active' || row?.state === 'payouts_held';
}

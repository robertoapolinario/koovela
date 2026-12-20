import type { Money } from '@koovela/platform-money';
import type { Kysely } from 'kysely';
import { buildJournalEntry } from '../ledger/journal.ts';
import { persistJournalEntry } from '../ledger/persist.ts';

export interface ReleasePendingInput {
  readonly professionalId: string;
  readonly professionalPayeeId: string;
  readonly correlationId: string;
  readonly businessPayeeId?: string | undefined;
}

export interface ReleasePendingResult {
  readonly releasedCount: number;
  readonly totalReleasedCents: bigint;
  readonly releasedPartIds: readonly string[];
  readonly journalIds: readonly string[];
}

export class InactiveProfessionalPayeeError extends Error {
  constructor(payeeId: string, state: string) {
    super(`Cannot release pending splits: professional payee "${payeeId}" is in state "${state}"`);
    this.name = 'InactiveProfessionalPayeeError';
  }
}

function isMissingColumnError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; errno?: unknown; cause?: unknown };
  if (rec.code === 'ER_BAD_FIELD_ERROR' || rec.errno === 1054) return true;
  if (rec.cause && rec.cause !== err) return isMissingColumnError(rec.cause);
  return false;
}

function asBigIntMoney(cents: bigint): Money {
  return cents as unknown as Money;
}

/**
 * Transitions `pending_professional` split parts to `settled` when a professional's payee
 * becomes `active`, recording a balanced transfer journal entry from `professional_pending`
 * to `professional_payable` (T024, REQ-PAG-043).
 */
export async function releasePendingProfessionalSplits(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Kysely<any>,
  input: ReleasePendingInput,
): Promise<ReleasePendingResult> {
  // Verify payee is active when present in payments_payee
  const payeeRow = await trx
    .selectFrom('payments_payee')
    .select(['id', 'state'])
    .where('id', '=', input.professionalPayeeId)
    .executeTakeFirst();

  if (payeeRow && payeeRow.state !== 'active') {
    throw new InactiveProfessionalPayeeError(input.professionalPayeeId, String(payeeRow.state));
  }

  const matchPayeeIds = Array.from(
    new Set(
      [input.professionalId, input.professionalPayeeId, input.businessPayeeId].filter(
        (id): id is string => Boolean(id),
      ),
    ),
  );

  let pendingParts;
  try {
    pendingParts = await trx
      .selectFrom('payments_split_part')
      .select(['id', 'split_id', 'payee_id', 'amount_cents', 'professional_id'])
      .where('party', '=', 'professional')
      .where('status', '=', 'pending_professional')
      .where((eb) =>
        eb.or([
          eb('professional_id', '=', input.professionalId),
          eb('payee_id', 'in', matchPayeeIds),
        ]),
      )
      .forUpdate()
      .execute();
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    pendingParts = await trx
      .selectFrom('payments_split_part')
      .select(['id', 'split_id', 'payee_id', 'amount_cents'])
      .where('party', '=', 'professional')
      .where('status', '=', 'pending_professional')
      .where('payee_id', 'in', matchPayeeIds)
      .forUpdate()
      .execute();
  }

  if (pendingParts.length === 0) {
    return Object.freeze({
      releasedCount: 0,
      totalReleasedCents: 0n,
      releasedPartIds: Object.freeze([]),
      journalIds: Object.freeze([]),
    });
  }

  const releasedPartIds: string[] = [];
  const journalIds: string[] = [];
  let totalReleasedCents = 0n;

  for (const part of pendingParts) {
    const partId = String(part.id);
    const previousPayeeId = part.payee_id ? String(part.payee_id) : undefined;
    const amountCents = BigInt(part.amount_cents);

    await trx
      .updateTable('payments_split_part')
      .set({
        status: 'settled',
        payee_id: input.professionalPayeeId,
      })
      .where('id', '=', partId)
      .execute();

    const transferEntry = buildJournalEntry({
      kind: 'fee_settled',
      referenceId: partId,
      postings: [
        {
          accountCode: 'professional_pending',
          amountCents: asBigIntMoney(amountCents),
          ...(previousPayeeId ? { payeeId: previousPayeeId } : {}),
        },
        {
          accountCode: 'professional_payable',
          amountCents: asBigIntMoney(-amountCents),
          payeeId: input.professionalPayeeId,
        },
      ],
    });

    const journalId = await persistJournalEntry(trx, transferEntry);
    releasedPartIds.push(partId);
    journalIds.push(journalId);
    totalReleasedCents += amountCents;
  }

  return Object.freeze({
    releasedCount: releasedPartIds.length,
    totalReleasedCents,
    releasedPartIds: Object.freeze(releasedPartIds),
    journalIds: Object.freeze(journalIds),
  });
}

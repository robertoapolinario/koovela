import { randomUUID } from 'node:crypto';
import type { Money } from '@koovela/platform-money';
import type { Kysely } from 'kysely';
import { JournalImbalanceError, type ImmutableJournalEntry } from './journal.ts';

function generateId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7 (never triggers audit PII digit heuristic).
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

export function extractMoneyCents(value: Money | bigint): bigint {
  if (typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'object' && value !== null && typeof value.cents === 'bigint') {
    return value.cents;
  }
  throw new JournalImbalanceError(`Posting amountCents must be Money or bigint, got ${typeof value}`);
}

/**
 * Persists a validated, balanced double-entry journal entry into `payments_journal`
 * and `payments_posting` inside the caller's transaction (REQ-PAG-055).
 */
export async function persistJournalEntry(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Kysely<any>,
  entry: ImmutableJournalEntry,
): Promise<string> {
  if (entry.postings.length === 0) {
    throw new JournalImbalanceError('Journal entry must have at least one posting');
  }

  let sum = 0n;
  const resolvedPostings: Array<{
    readonly accountCode: string;
    readonly payeeId: string | null;
    readonly amountCents: bigint;
  }> = [];

  for (const posting of entry.postings) {
    const cents = extractMoneyCents(posting.amountCents);
    sum += cents;
    resolvedPostings.push({
      accountCode: posting.accountCode,
      payeeId: posting.payeeId ?? null,
      amountCents: cents,
    });
  }

  if (sum !== 0n) {
    throw new JournalImbalanceError(
      `Journal entry "${entry.kind}" (${entry.referenceId}) is unbalanced: sum=${sum}`,
    );
  }

  const journalId = generateId('jrn');

  await trx
    .insertInto('payments_journal')
    .values({
      id: journalId,
      kind: entry.kind,
      reference_id: entry.referenceId,
    })
    .execute();

  for (const posting of resolvedPostings) {
    await trx
      .insertInto('payments_posting')
      .values({
        id: generateId('pst'),
        journal_id: journalId,
        account_code: posting.accountCode,
        payee_id: posting.payeeId,
        amount_cents: posting.amountCents.toString(),
      })
      .execute();
  }

  return journalId;
}

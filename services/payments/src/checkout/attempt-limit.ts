import { randomUUID } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import { sql, type Kysely } from 'kysely';

export const DEFAULT_CARD_ATTEMPT_LIMIT = 5;
export const DEFAULT_CARD_ATTEMPT_WINDOW_MS = 3_600_000;

export interface CardAttemptLimitInput {
  readonly consumerId: string;
  readonly deviceHash?: string | null | undefined;
  readonly ipHash?: string | null | undefined;
  readonly now?: Date | undefined;
  readonly limit?: number | undefined;
  readonly windowMs?: number | undefined;
}

export interface RecordRefusedCardAttemptInput {
  readonly consumerId: string;
  readonly deviceHash?: string | null | undefined;
  readonly ipHash?: string | null | undefined;
  readonly now?: Date | undefined;
}

function generateAttemptId(): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7 (avoids audit PII digit heuristic).
  return `att_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

async function countRecentByColumn(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  column: 'consumer_id' | 'device_hash' | 'ip_hash',
  value: string,
  cutoff: Date,
): Promise<number> {
  const row = await platformDb
    .selectFrom('payments_card_attempt')
    .select(sql<number>`count(*)`.as('cnt'))
    .where(column, '=', value)
    .where('refused_at', '>=', cutoff)
    .executeTakeFirst();
  return Number(row?.cnt ?? 0);
}

/**
 * Enforces the 5 refused card attempts per hour rate limit per consumer, device, or IP
 * (T030; REQ-PAG-025). Throws `AppError('payments.card_attempts_limited', 429)` when exceeded.
 */
export async function assertCardAttemptAllowed(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  input: CardAttemptLimitInput,
): Promise<void> {
  const now = input.now ?? new Date();
  const limit = input.limit ?? DEFAULT_CARD_ATTEMPT_LIMIT;
  const windowMs = input.windowMs ?? DEFAULT_CARD_ATTEMPT_WINDOW_MS;
  const cutoff = new Date(now.getTime() - windowMs);

  const consumerCount = await countRecentByColumn(platformDb, 'consumer_id', input.consumerId, cutoff);
  if (consumerCount >= limit) {
    throw new AppError('payments.card_attempts_limited', 429);
  }

  if (input.deviceHash) {
    const deviceCount = await countRecentByColumn(platformDb, 'device_hash', input.deviceHash, cutoff);
    if (deviceCount >= limit) {
      throw new AppError('payments.card_attempts_limited', 429);
    }
  }

  if (input.ipHash) {
    const ipCount = await countRecentByColumn(platformDb, 'ip_hash', input.ipHash, cutoff);
    if (ipCount >= limit) {
      throw new AppError('payments.card_attempts_limited', 429);
    }
  }
}

/**
 * Records a refused card attempt in `koovela_platform.payments_card_attempt` and returns
 * the current refusal count in the active 1-hour window (max across consumer/device/IP).
 */
export async function recordRefusedCardAttempt(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  input: RecordRefusedCardAttemptInput,
): Promise<number> {
  const now = input.now ?? new Date();
  const attemptId = generateAttemptId();

  await platformDb
    .insertInto('payments_card_attempt')
    .values({
      id: attemptId,
      consumer_id: input.consumerId,
      device_hash: input.deviceHash ?? null,
      ip_hash: input.ipHash ?? null,
      refused_at: now,
    })
    .execute();

  const cutoff = new Date(now.getTime() - DEFAULT_CARD_ATTEMPT_WINDOW_MS);
  const counts = [await countRecentByColumn(platformDb, 'consumer_id', input.consumerId, cutoff)];
  if (input.deviceHash) {
    counts.push(await countRecentByColumn(platformDb, 'device_hash', input.deviceHash, cutoff));
  }
  if (input.ipHash) {
    counts.push(await countRecentByColumn(platformDb, 'ip_hash', input.ipHash, cutoff));
  }
  return Math.max(...counts);
}

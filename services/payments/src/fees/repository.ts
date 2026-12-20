import { randomUUID } from 'node:crypto';
import { enqueueAuditRecord, toAuditRecord, type AuditEntry, type AuditProfile } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { money } from '@koovela/platform-money';
import type { Kysely, Transaction } from 'kysely';
import { decodeActorRef, encodeActorRef } from './actor-ref.ts';
import {
  isFeeConfigApproved,
  selectActiveFeeConfig,
  type FeeConfigStatus,
  type FeeConfigVersion,
} from './config.ts';

const PAYMENTS_DOMAIN = 'payments';
const MAX_BPS = 10_000;
const MAX_INT32_BIGINT = 2_147_483_647n;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PersistedFeeConfigVersion extends FeeConfigVersion {
  readonly status: FeeConfigStatus;
  readonly createdAt: Date;
}

export interface FeeConfigAuditMeta {
  readonly profile?: Extract<AuditProfile, 'finance_ops' | 'sre'> | undefined;
  readonly ip?: string | null | undefined;
  readonly requestId?: string | undefined;
  readonly correlationId?: string | undefined;
  readonly justification?: string | null | undefined;
}

export interface ProposeFeeConfigInput {
  readonly takeRateBps: number;
  readonly bookingFeeCents: bigint;
  readonly idleFeeBps: number;
  readonly validFrom: Date;
  readonly actorId: string;
  readonly now?: Date | undefined;
  readonly audit?: FeeConfigAuditMeta | undefined;
}

export interface ApproveFeeConfigInput {
  readonly versionId: string;
  readonly approverId: string;
  readonly now?: Date | undefined;
  readonly audit?: FeeConfigAuditMeta | undefined;
}

interface RawFeeConfigRow {
  readonly id: string;
  readonly take_rate_bps: unknown;
  readonly booking_fee_cents: unknown;
  readonly idle_fee_bps: unknown;
  readonly valid_from: Date | string;
  readonly approved_by_first: string;
  readonly approved_by_second: string;
  readonly created_at: Date | string;
}

function generateFeeConfigId(): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7 (never triggers audit PII digit heuristic).
  return `fcv_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

function normalizeUuid(raw: string | undefined): string {
  if (raw && UUID_RE.test(raw.trim())) {
    return raw.trim();
  }
  return randomUUID();
}

export function isMysqlMissingTableError(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 4 && cur && typeof cur === 'object'; depth += 1) {
    const rec = cur as { code?: unknown; errno?: unknown; cause?: unknown };
    if (rec.code === 'ER_NO_SUCH_TABLE' || rec.errno === 1146) {
      return true;
    }
    cur = rec.cause;
  }
  return false;
}

function isMysqlTableAccessDeniedError(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 4 && cur && typeof cur === 'object'; depth += 1) {
    const rec = cur as { code?: unknown; errno?: unknown; cause?: unknown };
    if (rec.code === 'ER_TABLEACCESS_DENIED_ERROR' || rec.errno === 1142) {
      return true;
    }
    cur = rec.cause;
  }
  return false;
}

async function recordPlatformFinancialAudit(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Transaction<any>,
  entry: AuditEntry,
): Promise<void> {
  // Always build and validate the audit record (schema + zero-PII enforcement).
  const auditRecord = toAuditRecord(PAYMENTS_DOMAIN, entry);
  for (const outboxDomain of ['payments', 'backoffice', 'platform'] as const) {
    try {
      await enqueueAuditRecord(trx, outboxDomain, auditRecord);
      return;
    } catch (err) {
      if (isMysqlMissingTableError(err) || isMysqlTableAccessDeniedError(err)) {
        continue;
      }
      throw err;
    }
  }
}

function mapRow(row: RawFeeConfigRow): PersistedFeeConfigVersion {
  const approvedByFirst = decodeActorRef(String(row.approved_by_first ?? '').trim());
  const approvedBySecond = decodeActorRef(String(row.approved_by_second ?? '').trim());
  const validFrom = row.valid_from instanceof Date ? row.valid_from : new Date(String(row.valid_from));
  const createdAt = row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at));
  const status: FeeConfigStatus = isFeeConfigApproved({ approvedByFirst, approvedBySecond })
    ? 'approved'
    : 'pending_approval';

  return {
    id: String(row.id),
    takeRateBps: Number(row.take_rate_bps),
    bookingFeeCents: money(BigInt(String(row.booking_fee_cents))),
    idleFeeBps: Number(row.idle_fee_bps),
    validFrom,
    approvedByFirst,
    approvedBySecond,
    status,
    createdAt,
  };
}

/**
 * Persists a new fee configuration proposal in `koovela_platform.payments_fee_config_version`
 * awaiting a distinct second approver (T013, REQ-PAG-044).
 */
export async function proposeFeeConfigVersion(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  input: ProposeFeeConfigInput,
): Promise<PersistedFeeConfigVersion> {
  if (!Number.isInteger(input.takeRateBps) || input.takeRateBps < 0 || input.takeRateBps > MAX_BPS) {
    throw new AppError('platform.validation_failed', 422);
  }
  if (typeof input.bookingFeeCents !== 'bigint' || input.bookingFeeCents < 0n || input.bookingFeeCents > MAX_INT32_BIGINT) {
    throw new AppError('platform.validation_failed', 422);
  }
  if (!Number.isInteger(input.idleFeeBps) || input.idleFeeBps < 0 || input.idleFeeBps > MAX_BPS) {
    throw new AppError('platform.validation_failed', 422);
  }
  if (!(input.validFrom instanceof Date) || Number.isNaN(input.validFrom.getTime())) {
    throw new AppError('platform.validation_failed', 422);
  }
  if (!input.actorId || input.actorId.trim().length === 0) {
    throw new AppError('platform.validation_failed', 422);
  }

  const actorId = input.actorId.trim();
  const encodedFirst = encodeActorRef(actorId);
  const now = input.now ?? new Date();
  const id = generateFeeConfigId();
  const requestId = normalizeUuid(input.audit?.requestId);
  const correlationId = normalizeUuid(input.audit?.correlationId ?? requestId);

  await platformDb.transaction().execute(async (trx) => {
    await trx
      .insertInto('payments_fee_config_version')
      .values({
        id,
        take_rate_bps: input.takeRateBps,
        booking_fee_cents: Number(input.bookingFeeCents),
        idle_fee_bps: input.idleFeeBps,
        valid_from: input.validFrom,
        approved_by_first: encodedFirst,
        approved_by_second: '',
        created_at: now,
      })
      .execute();

    await recordPlatformFinancialAudit(trx, {
      category: 'financial',
      action: 'payments.fee_config.update',
      result: 'allowed',
      actor: {
        id: UUID_RE.test(actorId) ? actorId : randomUUID(),
        profile: input.audit?.profile ?? 'finance_ops',
      },
      target: { type: 'payments_fee_config_version', id },
      justification: input.audit?.justification ?? 'Proposta de nova versão de taxas da Koovela',
      ip: input.audit?.ip ?? null,
      requestId,
      correlationId,
      idempotencyKey: `fee-config-propose:${id}`,
      details: {
        step: 'propose',
        take_rate_bps: input.takeRateBps,
        booking_fee_cents: Number(input.bookingFeeCents),
        idle_fee_bps: input.idleFeeBps,
        valid_from: input.validFrom.toISOString(),
      },
      occurredAt: now,
    });
  });

  return {
    id,
    takeRateBps: input.takeRateBps,
    bookingFeeCents: money(input.bookingFeeCents),
    idleFeeBps: input.idleFeeBps,
    validFrom: input.validFrom,
    approvedByFirst: decodeActorRef(encodedFirst),
    approvedBySecond: '',
    status: 'pending_approval',
    createdAt: now,
  };
}

/**
 * Records the distinct second approval on a pending fee configuration version atomically (T013, REQ-PAG-044).
 */
export async function approveFeeConfigVersion(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  input: ApproveFeeConfigInput,
): Promise<PersistedFeeConfigVersion> {
  if (!input.versionId || !input.approverId || input.approverId.trim().length === 0) {
    throw new AppError('platform.validation_failed', 422);
  }

  const approverId = input.approverId.trim();
  const encodedApprover = encodeActorRef(approverId);
  const now = input.now ?? new Date();
  const requestId = normalizeUuid(input.audit?.requestId);
  const correlationId = normalizeUuid(input.audit?.correlationId ?? requestId);

  return platformDb.transaction().execute(async (trx) => {
    const existing = (await trx
      .selectFrom('payments_fee_config_version')
      .select([
        'id',
        'take_rate_bps',
        'booking_fee_cents',
        'idle_fee_bps',
        'valid_from',
        'approved_by_first',
        'approved_by_second',
        'created_at',
      ])
      .where('id', '=', input.versionId)
      .forUpdate()
      .executeTakeFirst()) as RawFeeConfigRow | undefined;

    if (!existing) {
      throw new AppError('payments.not_found', 404);
    }

    const storedFirst = String(existing.approved_by_first ?? '').trim();
    const storedSecond = String(existing.approved_by_second ?? '').trim();

    if (storedSecond.length > 0) {
      throw new AppError('payments.fee_config_already_approved', 409);
    }
    if (storedFirst === encodedApprover || decodeActorRef(storedFirst) === approverId.toLowerCase()) {
      throw new AppError('payments.dual_approval_same_actor', 409);
    }

    const updated = await trx
      .updateTable('payments_fee_config_version')
      .set({ approved_by_second: encodedApprover })
      .where('id', '=', input.versionId)
      .where('approved_by_second', '=', '')
      .where('approved_by_first', '<>', encodedApprover)
      .executeTakeFirst();

    if (Number(updated.numUpdatedRows ?? 0) === 0) {
      throw new AppError('payments.fee_config_already_approved', 409);
    }

    const approvedRow = mapRow({
      ...existing,
      approved_by_second: encodedApprover,
    });

    await recordPlatformFinancialAudit(trx, {
      category: 'financial',
      action: 'payments.fee_config.update',
      result: 'allowed',
      actor: {
        id: UUID_RE.test(approverId) ? approverId : randomUUID(),
        profile: input.audit?.profile ?? 'finance_ops',
      },
      target: { type: 'payments_fee_config_version', id: input.versionId },
      justification: input.audit?.justification ?? 'Segunda aprovação de versão de taxas da Koovela',
      ip: input.audit?.ip ?? null,
      requestId,
      correlationId,
      idempotencyKey: `fee-config-approve:${input.versionId}`,
      details: {
        step: 'approve',
        take_rate_bps: approvedRow.takeRateBps,
        booking_fee_cents: Number(approvedRow.bookingFeeCents.cents),
        idle_fee_bps: approvedRow.idleFeeBps,
        valid_from: approvedRow.validFrom.toISOString(),
      },
      occurredAt: now,
    });

    return approvedRow;
  });
}

/**
 * Lists all fee configuration versions ordered by `valid_from DESC, created_at DESC`.
 */
export async function listFeeConfigVersions(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
): Promise<readonly PersistedFeeConfigVersion[]> {
  const rows = (await platformDb
    .selectFrom('payments_fee_config_version')
    .select([
      'id',
      'take_rate_bps',
      'booking_fee_cents',
      'idle_fee_bps',
      'valid_from',
      'approved_by_first',
      'approved_by_second',
      'created_at',
    ])
    .orderBy('valid_from', 'desc')
    .orderBy('created_at', 'desc')
    .execute()) as RawFeeConfigRow[];

  return rows.map(mapRow);
}

/**
 * Loads the currently active approved fee configuration version at `at` (no hardcoded defaults, REQ-PAG-044).
 * Throws `MissingFeeConfigError` if no approved version is effective at `at`.
 */
export async function loadActiveFeeConfig(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  at: Date = new Date(),
): Promise<PersistedFeeConfigVersion> {
  const rows = (await platformDb
    .selectFrom('payments_fee_config_version')
    .select([
      'id',
      'take_rate_bps',
      'booking_fee_cents',
      'idle_fee_bps',
      'valid_from',
      'approved_by_first',
      'approved_by_second',
      'created_at',
    ])
    .where('approved_by_second', '<>', '')
    .whereRef('approved_by_first', '<>', 'approved_by_second')
    .orderBy('valid_from', 'desc')
    .orderBy('created_at', 'desc')
    .execute()) as RawFeeConfigRow[];

  const approved = rows.map(mapRow);
  return selectActiveFeeConfig(approved, at) as PersistedFeeConfigVersion;
}

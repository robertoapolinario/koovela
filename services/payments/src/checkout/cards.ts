import { randomUUID } from 'node:crypto';
import type { PaymentProvider } from '@koovela/platform-payments';
import { AppError } from '@koovela/platform-errors';
import { enqueue } from '@koovela/platform-outbox';
import type { Kysely } from 'kysely';

const PAYMENTS_DOMAIN = 'payments';
const PAYMENTS_EXCHANGE = 'payments.events';

export type CardConsentKind = 'purchase' | 'fee' | 'recurring';

export interface SaveCardInput {
  readonly consumerId: string;
  readonly pspCardToken: string;
  readonly brand: string;
  readonly last4: string;
  readonly expMonth: number;
  readonly expYear: number;
  readonly consentPurchase?: boolean | undefined;
  readonly consentFee?: boolean | undefined;
  readonly consentRecurring?: boolean | undefined;
  readonly now?: Date | undefined;
}

export interface SavedCardView {
  readonly card_id: string;
  readonly brand: string;
  readonly last4: string;
  readonly exp_month: number;
  readonly exp_year: number;
  readonly is_expired: boolean;
  readonly consent_purchase_at: string | null;
  readonly consent_fee_at: string | null;
  readonly consent_recurring_at: string | null;
}

export interface UsableSavedCard {
  readonly cardId: string;
  readonly consumerId: string;
  readonly pspCardToken: string;
  readonly brand: string;
  readonly last4: string;
  readonly expMonth: number;
  readonly expYear: number;
}

interface SavedCardRow {
  id: string;
  consumer_id: string | null;
  consumer_ref?: string | null;
  psp_card_token: string;
  brand: string;
  last4: string;
  exp_month: number;
  exp_year: number;
  consent_purchase_at: Date | string | null;
  consent_fee_at: Date | string | null;
  consent_recurring_at: Date | string | null;
  consent_recurring_revoked_at: Date | string | null;
  removed_at: Date | string | null;
  blocked_at: Date | string | null;
}

function generateCardId(): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7 (avoids audit PII digit heuristic).
  return `crd_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

function toIsoOrNull(val: Date | string | null | undefined): string | null {
  if (val === null || val === undefined) return null;
  return new Date(val).toISOString();
}

/**
 * Dono do cartão salvo (0013): `consumer_ref` CHAR(36) guarda o id do consumidor; `consumer_id` CHAR(26)
 * fica só para ids que cabem nele, até a fase contract. Leituras aceitam as duas colunas.
 */
export function savedCardOwner(consumerId: string): { consumer_ref: string; consumer_id: string | null } {
  return { consumer_ref: consumerId, consumer_id: consumerId.length <= 26 ? consumerId : null };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function ownedBy(consumerId: string): (eb: any) => any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (eb: any) => eb.or([eb('consumer_ref', '=', consumerId), eb('consumer_id', '=', consumerId)]);
}

export function isCardExpired(expMonth: number, expYear: number, now: Date = new Date()): boolean {
  const currentYear = now.getUTCFullYear();
  const currentMonth = now.getUTCMonth() + 1;
  return expYear < currentYear || (expYear === currentYear && expMonth < currentMonth);
}

function toSavedCardView(row: SavedCardRow, now: Date): SavedCardView {
  return {
    card_id: row.id,
    brand: row.brand,
    last4: row.last4,
    exp_month: Number(row.exp_month),
    exp_year: Number(row.exp_year),
    is_expired: isCardExpired(Number(row.exp_month), Number(row.exp_year), now),
    consent_purchase_at: toIsoOrNull(row.consent_purchase_at),
    consent_fee_at: toIsoOrNull(row.consent_fee_at),
    consent_recurring_at: row.consent_recurring_revoked_at ? null : toIsoOrNull(row.consent_recurring_at),
  };
}

/**
 * Persists a tokenized saved card in `koovela_platform.payments_saved_card` (T030; REQ-PAG-003/024).
 * Never stores PAN/CVV and never returns `psp_card_token` in the view.
 */
export async function saveCard(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  input: SaveCardInput,
): Promise<SavedCardView> {
  if (!input.pspCardToken.trim()) {
    throw new AppError('platform.validation', 422);
  }
  if (!/^\d{4}$/.test(input.last4)) {
    throw new AppError('platform.validation', 422);
  }
  if (!Number.isInteger(input.expMonth) || input.expMonth < 1 || input.expMonth > 12) {
    throw new AppError('platform.validation', 422);
  }
  if (!Number.isInteger(input.expYear) || input.expYear < 2020) {
    throw new AppError('platform.validation', 422);
  }

  const now = input.now ?? new Date();
  const cardId = generateCardId();
  const consentPurchaseAt = input.consentPurchase !== false ? now : null;
  const consentFeeAt = input.consentFee === true ? now : null;
  const consentRecurringAt = input.consentRecurring === true ? now : null;

  await platformDb
    .insertInto('payments_saved_card')
    .values({
      id: cardId,
      ...savedCardOwner(input.consumerId),
      psp_card_token: input.pspCardToken,
      brand: input.brand,
      last4: input.last4,
      exp_month: input.expMonth,
      exp_year: input.expYear,
      consent_purchase_at: consentPurchaseAt,
      consent_fee_at: consentFeeAt,
      consent_recurring_at: consentRecurringAt,
      consent_recurring_revoked_at: null,
      removed_at: null,
      blocked_at: null,
    })
    .execute();

  return {
    card_id: cardId,
    brand: input.brand,
    last4: input.last4,
    exp_month: input.expMonth,
    exp_year: input.expYear,
    is_expired: isCardExpired(input.expMonth, input.expYear, now),
    consent_purchase_at: toIsoOrNull(consentPurchaseAt),
    consent_fee_at: toIsoOrNull(consentFeeAt),
    consent_recurring_at: toIsoOrNull(consentRecurringAt),
  };
}

/**
 * Lists non-removed saved cards for a consumer, computing `is_expired` against `now`.
 * Never returns `psp_card_token`.
 */
export async function listSavedCards(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  consumerId: string,
  now: Date = new Date(),
): Promise<SavedCardView[]> {
  const rows = (await platformDb
    .selectFrom('payments_saved_card')
    .select([
      'id',
      'consumer_id',
      'consumer_ref',
      'brand',
      'last4',
      'exp_month',
      'exp_year',
      'consent_purchase_at',
      'consent_fee_at',
      'consent_recurring_at',
      'consent_recurring_revoked_at',
      'removed_at',
      'blocked_at',
    ])
    .where(ownedBy(consumerId))
    .where('removed_at', 'is', null)
    .orderBy('created_at', 'desc')
    .execute()) as SavedCardRow[];

  return rows.map((row) => toSavedCardView(row, now));
}

/**
 * Cartão salvo com consentimento de cobrança recorrente vigente (não revogado, não removido, não
 * bloqueado e dentro da validade), o mais recente, para a série com sinal da 013 (REQ-SER-003).
 * Somente leitura; nunca devolve o token do PSP.
 */
export async function findRecurringConsent(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  consumerId: string,
  now: Date = new Date(),
): Promise<{ saved_card_id: string; consent_recurring_at: string } | null> {
  const rows = (await platformDb
    .selectFrom('payments_saved_card')
    .select(['id', 'exp_month', 'exp_year', 'consent_recurring_at'])
    .where(ownedBy(consumerId))
    .where('removed_at', 'is', null)
    .where('blocked_at', 'is', null)
    .where('consent_recurring_at', 'is not', null)
    .where('consent_recurring_revoked_at', 'is', null)
    .orderBy('consent_recurring_at', 'desc')
    .execute()) as { id: string; exp_month: number; exp_year: number; consent_recurring_at: Date | string }[];
  const card = rows.find((r) => !isCardExpired(Number(r.exp_month), Number(r.exp_year), now));
  if (!card) return null;
  return { saved_card_id: card.id, consent_recurring_at: new Date(card.consent_recurring_at).toISOString() };
}

/**
 * Validates ownership, non-removal, non-blocked status, expiry, and matching consent
 * before returning the internal PSP token for charging.
 */
export async function getUsableSavedCard(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  consumerId: string,
  cardId: string,
  requiredConsent: CardConsentKind,
  now: Date = new Date(),
): Promise<UsableSavedCard> {
  const row = (await platformDb
    .selectFrom('payments_saved_card')
    .select([
      'id',
      'consumer_id',
      'consumer_ref',
      'psp_card_token',
      'brand',
      'last4',
      'exp_month',
      'exp_year',
      'consent_purchase_at',
      'consent_fee_at',
      'consent_recurring_at',
      'consent_recurring_revoked_at',
      'removed_at',
      'blocked_at',
    ])
    .where('id', '=', cardId)
    .where(ownedBy(consumerId))
    .where('removed_at', 'is', null)
    .executeTakeFirst()) as SavedCardRow | undefined;

  if (!row) {
    throw new AppError('payments.card_not_found', 404);
  }
  if (row.blocked_at !== null) {
    throw new AppError('payments.card_blocked', 403);
  }
  if (isCardExpired(Number(row.exp_month), Number(row.exp_year), now)) {
    throw new AppError('payments.card_expired', 422);
  }

  if (requiredConsent === 'purchase' && row.consent_purchase_at === null) {
    throw new AppError('payments.card_consent_required', 403);
  }
  if (requiredConsent === 'fee' && row.consent_fee_at === null) {
    throw new AppError('payments.card_consent_required', 403);
  }
  if (
    requiredConsent === 'recurring' &&
    (row.consent_recurring_at === null || row.consent_recurring_revoked_at !== null)
  ) {
    throw new AppError('payments.card_consent_required', 403);
  }

  return {
    cardId: row.id,
    consumerId: row.consumer_ref ?? row.consumer_id ?? consumerId,
    pspCardToken: row.psp_card_token,
    brand: row.brand,
    last4: row.last4,
    expMonth: Number(row.exp_month),
    expYear: Number(row.exp_year),
  };
}

/**
 * Removes a saved card owned by `consumerId`: deletes token at the PSP and sets `removed_at`.
 * Returns 404 if the card does not exist or belongs to another consumer.
 */
export async function removeSavedCard(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  provider: PaymentProvider,
  input: { readonly consumerId: string; readonly cardId: string; readonly now?: Date | undefined },
): Promise<void> {
  const row = (await platformDb
    .selectFrom('payments_saved_card')
    .select(['id', 'psp_card_token'])
    .where('id', '=', input.cardId)
    .where(ownedBy(input.consumerId))
    .where('removed_at', 'is', null)
    .executeTakeFirst()) as { id: string; psp_card_token: string } | undefined;

  if (!row) {
    throw new AppError('payments.card_not_found', 404);
  }

  await provider.deleteCardToken(row.psp_card_token);

  const now = input.now ?? new Date();
  await platformDb
    .updateTable('payments_saved_card')
    .set({ removed_at: now })
    .where('id', '=', input.cardId)
    .where(ownedBy(input.consumerId))
    .execute();
}

/**
 * Autoriza a cobrança recorrente num cartão já salvo (REQ-PAG-024, REQ-SER-003). Só o dono, com o
 * cartão vigente. Repetir renova a data: a 013 cobra o cartão de autorização mais recente
 * (`findRecurringConsent`), que precisa ser o último que o consumidor escolheu.
 */
export async function grantRecurringConsent(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  input: { readonly consumerId: string; readonly cardId: string; readonly now?: Date | undefined },
): Promise<{ readonly consentRecurringAt: string }> {
  const now = input.now ?? new Date();
  await getUsableSavedCard(platformDb, input.consumerId, input.cardId, 'purchase', now);
  await platformDb
    .updateTable('payments_saved_card')
    .set({ consent_recurring_at: now, consent_recurring_revoked_at: null })
    .where('id', '=', input.cardId)
    .where(ownedBy(input.consumerId))
    .where('removed_at', 'is', null)
    .execute();
  return { consentRecurringAt: now.toISOString() };
}

/**
 * Revokes recurring consent on a saved card and enqueues `payments.card_consent.revoked.v1`
 * via `@koovela/platform-outbox` (REQ-PAG-024).
 *
 * Na borda, a credencial do consumidor não traz estabelecimento: a revogação vale mesmo assim, sem o
 * evento. A cobrança por ocorrência relê a autorização e recusa o cartão (`payments.card_consent_required`).
 */
export async function revokeRecurringConsent(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tenantDb: Kysely<any> | undefined,
  input: {
    readonly tenantId?: string | undefined;
    readonly consumerId: string;
    readonly cardId: string;
    readonly correlationId: string;
    readonly now?: Date | undefined;
  },
): Promise<void> {
  const row = (await platformDb
    .selectFrom('payments_saved_card')
    .select(['id', 'consent_recurring_at', 'consent_recurring_revoked_at'])
    .where('id', '=', input.cardId)
    .where(ownedBy(input.consumerId))
    .where('removed_at', 'is', null)
    .executeTakeFirst()) as
    | { id: string; consent_recurring_at: Date | string | null; consent_recurring_revoked_at: Date | string | null }
    | undefined;

  if (!row) {
    throw new AppError('payments.card_not_found', 404);
  }

  const now = input.now ?? new Date();
  await platformDb
    .updateTable('payments_saved_card')
    .set({ consent_recurring_revoked_at: now })
    .where('id', '=', input.cardId)
    .where(ownedBy(input.consumerId))
    .execute();

  if (!tenantDb || !input.tenantId) return;
  await enqueue(tenantDb as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
    event_id: randomUUID(),
    event_type: 'payments.card_consent.revoked.v1',
    version: 1,
    tenant_id: input.tenantId,
    occurred_at: now.toISOString(),
    actor: { id: input.consumerId, type: 'user' },
    correlation_id: input.correlationId,
    data: {
      card_id: input.cardId,
      consumer_id: input.consumerId,
      consent: 'recurring',
      revoked_at: now.toISOString(),
    },
  });
}

export const SAVED_CARD_ANONYMIZE_DAYS = 30;
const DAY_MS = 86_400_000;

/**
 * Anonimiza cartões salvos removidos há >= 30 dias (CONST IV; data-model.md):
 * limpa `psp_card_token`, `brand`, `last4` e validade (`exp_month`/`exp_year`), mantendo
 * apenas o registro mínimo sem dado sensível para rastreabilidade.
 */
export async function anonymizeRemovedSavedCards(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - SAVED_CARD_ANONYMIZE_DAYS * DAY_MS);
  const res = await platformDb
    .updateTable('payments_saved_card')
    .set({
      psp_card_token: '',
      brand: '',
      last4: '0000',
      exp_month: 0,
      exp_year: 0,
    })
    .where('removed_at', 'is not', null)
    .where('removed_at', '<=', cutoff)
    .where((eb) =>
      eb.or([
        eb('psp_card_token', '!=', ''),
        eb('brand', '!=', ''),
        eb('last4', '!=', '0000'),
        eb('exp_month', '!=', 0),
        eb('exp_year', '!=', 0),
      ]),
    )
    .executeTakeFirst();
  return Number(res.numUpdatedRows ?? 0n);
}

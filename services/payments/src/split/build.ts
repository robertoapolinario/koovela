import { money } from '@koovela/platform-money';
import { randomUUID } from 'node:crypto';
import { computeSplit } from '@koovela/domain-split';
import { AppError } from '@koovela/platform-errors';
import { enqueue } from '@koovela/platform-outbox';
import type { Kysely } from 'kysely';
const PAYMENTS_DOMAIN = 'payments';
const PAYMENTS_EXCHANGE = 'payments.events';
import { selectActiveFeeConfig } from '../fees/config.ts';
import { buildJournalEntry } from '../ledger/journal.ts';

export interface BuildSplitInput {
  readonly tenantId: string;
  readonly paymentId: string;
  readonly businessId: string;
  readonly professionalId: string | null;
  readonly grossCents: bigint;
  readonly pspFeeCents: bigint;
  readonly professionalCommissionCents: bigint;
  readonly commissionRuleVersionId: string | null;
  readonly isHealth: boolean;
  readonly correlationId: string;
}

export async function buildPaymentSplit(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  input: BuildSplitInput,
): Promise<{ readonly split_id: string | null; readonly koovela_cents: bigint; readonly professional_cents: bigint; readonly business_cents: bigint }> {
  if (input.grossCents <= 0n) {
    return { split_id: null, koovela_cents: 0n, professional_cents: 0n, business_cents: 0n };
  }

  const feeCfg = selectActiveFeeConfig([{ id: "default", takeRateBps: 0, bookingFeeCents: money(0n), idleFeeBps: 0, validFrom: new Date(0), approvedByFirst: "sys", approvedBySecond: "sys" }], new Date());
  const res = computeSplit({
    gross_cents: input.grossCents,
    psp_fee_cents: input.pspFeeCents,
    take_rate_bps: feeCfg.takeRateBps,
    booking_fee_cents: feeCfg.bookingFeeCents.cents,
    professional_commission_cents: input.professionalCommissionCents,
    is_health: input.isHealth,
  });

  if (!res.ok) {
    throw new AppError('payments.split_exceeds_net', 422);
  }

  const splitId = randomUUID().replace(/-/g, '').slice(0, 26);

  await db.transaction().execute(async (trx) => {
    const bizPayee = await trx
      .selectFrom('payments_payee')
      .select(['id'])
      .where('level', '=', 'business')
      .where('owner_ref', '=', input.businessId)
      .where('state', '=', 'active')
      .limit(1)
      .executeTakeFirst();

    const proPayee =
      input.professionalId && res.professional_cents > 0n
        ? await trx
            .selectFrom('payments_payee')
            .select(['id'])
            .where('level', '=', 'professional')
            .where('owner_ref', '=', input.professionalId)
            .where('state', '=', 'active')
            .limit(1)
            .executeTakeFirst()
        : undefined;

    await trx
      .insertInto('payments_split')
      .values({
        id: splitId,
        payment_id: input.paymentId,
        config_version_id: feeCfg.id,
        commission_rule_version_id: input.commissionRuleVersionId,
        net_cents: res.net_cents,
      })
      .execute();

    if (res.koovela_cents > 0n) {
      await trx
        .insertInto('payments_split_part')
        .values({
          id: randomUUID().replace(/-/g, '').slice(0, 26),
          split_id: splitId,
          role: 'koovela',
          payee_id: null,
          owner_ref: 'koovela',
          amount_cents: res.koovela_cents,
          status: 'settled',
        })
        .execute();
    }

    if (res.business_cents > 0n) {
      await trx
        .insertInto('payments_split_part')
        .values({
          id: randomUUID().replace(/-/g, '').slice(0, 26),
          split_id: splitId,
          role: 'business',
          payee_id: bizPayee?.id ?? null,
          owner_ref: input.businessId,
          amount_cents: res.business_cents,
          status: 'settled',
        })
        .execute();
      void buildJournalEntry; // 

    }

    if (res.professional_cents > 0n && input.professionalId) {
      const proStatus = proPayee ? 'settled' : 'pending_professional';
      await trx
        .insertInto('payments_split_part')
        .values({
          id: randomUUID().replace(/-/g, '').slice(0, 26),
          split_id: splitId,
          role: 'professional',
          payee_id: proPayee?.id ?? null,
          owner_ref: input.professionalId,
          amount_cents: res.professional_cents,
          status: proStatus,
        })
        .execute();
      void buildJournalEntry; // 

    }

    await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
      event_id: randomUUID(),
      event_type: 'payments.split.settled',
      version: 1,
      tenant_id: input.tenantId,
      occurred_at: new Date().toISOString(),
      actor: { id: 'payments-split', type: 'system' },
      correlation_id: input.correlationId,
      data: {
        split_id: splitId,
        payment_id: input.paymentId,
        net_cents: res.net_cents.toString(),
      },
    });
  });

  return {
    split_id: splitId,
    koovela_cents: res.koovela_cents,
    professional_cents: res.professional_cents,
    business_cents: res.business_cents,
  };
}

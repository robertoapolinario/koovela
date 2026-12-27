import type { Kysely, Transaction } from 'kysely';
import { calculateCommission, resolveCommissionRule, type CommissionRuleCandidate } from '@koovela/domain-commission';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { WorkforceTenantDb } from '../db.ts';
import type { WorkforceSpaces } from '../tenant-db.ts';
import { uuidV5 } from '../uuid-v5.ts';

/**
 * Projeção idempotente de `workforce_commission_entry` (spec 007 T048, REQ-EQP-051, D68):
 * - Consome `scheduling.appointment.completed.v1` (009) → gera `earning` com status `estimated`.
 * - Consome eventos de `payments.events` (012):
 *   - `payments.payment.approved.v1` e `payments.payment.on_site_recorded.v1` → gera `earning`
 *     proporcional com status `confirmed` (D68: sinal online + restante no local).
 *   - `payments.refund.succeeded.v1`, `payments.payment.voided.v1` e `payments.chargeback.lost.v1`
 *     → gera linha nova `kind: 'reversal', status: 'reversed'` sem editar o lançamento original.
 *   - `payments.chargeback.opened.v1` e `payments.chargeback.won.v1` → ignorados (D68: só desconta
 *     quando a contestação é perdida).
 * - Idempotente por `(consumer, event_id)` em `workforce_inbox` e `entry_id` determinístico (UUIDv5).
 */
export const commissionSchedulingTopology: Topology = {
  exchange: 'scheduling.events',
  queue: 'workforce.commission.scheduling',
  bindings: ['scheduling.appointment.completed.v1'],
  dlq: 'workforce.commission.scheduling.dlq',
};

export const commissionPaymentsTopology: Topology = {
  exchange: 'payments.events',
  queue: 'workforce.commission.payments',
  bindings: [
    'payments.payment.approved.v1',
    'payments.payment.on_site_recorded.v1',
    'payments.payment.voided.v1',
    'payments.refund.succeeded.v1',
    'payments.chargeback.opened.v1',
    'payments.chargeback.won.v1',
    'payments.chargeback.lost.v1',
  ],
  dlq: 'workforce.commission.payments.dlq',
};

const SCHEDULING_CONSUMER = 'commission-scheduling';
const PAYMENTS_CONSUMER = 'commission-payments';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

function readAmountCents(value: unknown): bigint | null {
  if (typeof value === 'bigint' && value > 0n) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return BigInt(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const b = BigInt(value);
    return b > 0n ? b : null;
  }
  return null;
}

function readMoneyField(data: Record<string, unknown>, key: string): { cents: bigint; currency: string } | null {
  const raw = data[key];
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const cents = readAmountCents(obj.amount_cents);
  if (cents === null) return null;
  const currency = typeof obj.currency === 'string' && obj.currency.length === 3 ? obj.currency : 'BRL';
  return { cents, currency };
}

function readPaymentAmount(data: Record<string, unknown>): { cents: bigint; currency: string } | null {
  const direct = readAmountCents(data.amount_cents);
  if (direct !== null) {
    const currency = typeof data.currency === 'string' && data.currency.length === 3 ? data.currency : 'BRL';
    return { cents: direct, currency };
  }
  return readMoneyField(data, 'amount');
}

function isDuplicateError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return code === 'ER_DUP_ENTRY';
}

async function claimInbox(tx: Transaction<WorkforceTenantDb>, consumer: string, eventId: string): Promise<boolean> {
  try {
    await tx.insertInto('workforce_inbox').values({ consumer, event_id: eventId }).execute();
    return true;
  } catch (err) {
    if (isDuplicateError(err)) return false;
    throw err;
  }
}

export async function projectAppointmentCompleted(
  tdb: Kysely<WorkforceTenantDb>,
  env: Envelope,
): Promise<'projected' | 'duplicate' | 'ignored' | 'no_rule'> {
  if (env.event_type !== 'scheduling.appointment.completed.v1') return 'ignored';
  const data = (env.data ?? {}) as Record<string, unknown>;
  const appointmentId = data.appointment_id;
  const businessId = data.business_id;
  const branchId = data.branch_id;
  const professionalId = data.professional_id;
  if (!isUuid(appointmentId) || !isUuid(businessId) || !isUuid(branchId) || !isUuid(professionalId)) {
    return 'ignored';
  }
  const moneyField = readMoneyField(data, 'final_amount') ?? readMoneyField(data, 'price_snapshot');
  if (!moneyField) return 'ignored';

  const serviceId = isUuid(data.item_id) ? data.item_id : null;
  const occurredAt = new Date(env.occurred_at);
  const feeCents = readAmountCents(data.payment_fees_cents) ?? 0n;
  const discountCents = readAmountCents(data.discount_cents) ?? 0n;

  return tdb.transaction().execute(async (tx) => {
    if (!(await claimInbox(tx, SCHEDULING_CONSUMER, env.event_id))) return 'duplicate';

    const settingsRow = await tx
      .selectFrom('workforce_commission_settings')
      .selectAll()
      .where('business_id', '=', uuidToBin(businessId))
      .where('valid_from', '<=', occurredAt)
      .orderBy('valid_from', 'desc')
      .orderBy('created_at', 'desc')
      .executeTakeFirst();

    const allRules = await tx
      .selectFrom('workforce_commission_rule')
      .selectAll()
      .where('business_id', '=', uuidToBin(businessId))
      .execute();

    const candidates: CommissionRuleCandidate[] = allRules.map((rr) => ({
      rule_id: binToUuid(rr.rule_id),
      version_id: binToUuid(rr.version_id),
      level: rr.level,
      professional_id: rr.professional_id ? binToUuid(rr.professional_id) : null,
      service_id: rr.service_id ? binToUuid(rr.service_id) : null,
      rate_bps: Number(rr.rate_bps),
      owner_share_bps: rr.owner_share_bps !== null ? Number(rr.owner_share_bps) : null,
      floor_cents: rr.floor_cents !== null ? BigInt(rr.floor_cents) : null,
      cap_cents: rr.cap_cents !== null ? BigInt(rr.cap_cents) : null,
      valid_from: new Date(rr.valid_from),
      valid_to: rr.valid_to ? new Date(rr.valid_to) : null,
    }));

    const rule = resolveCommissionRule(candidates, {
      professional_id: professionalId,
      service_id: serviceId ?? businessId,
      at: occurredAt,
    });
    if (!rule) return 'no_rule';

    const calc = calculateCommission({
      full_price_cents: moneyField.cents,
      discount_cents: discountCents,
      payment_fees_cents: feeCents,
      settings: {
        base: settingsRow?.base ?? 'discounted',
        deduct_payment_fees: settingsRow ? Boolean(Number(settingsRow.deduct_payment_fees)) : false,
      },
      rule,
    });

    const entryId = uuidV5('workforce:commission-entry', env.event_id);
    await tx
      .insertInto('workforce_commission_entry')
      .values({
        entry_id: uuidToBin(entryId),
        professional_id: uuidToBin(professionalId),
        business_id: uuidToBin(businessId),
        branch_id: uuidToBin(branchId),
        appointment_id: uuidToBin(appointmentId),
        service_id: serviceId ? uuidToBin(serviceId) : null,
        kind: 'earning',
        status: 'estimated',
        base_cents: calc.base_cents,
        amount_cents: calc.commission_cents,
        currency: moneyField.currency,
        rate_bps: rule.rate_bps,
        rule_version_id: uuidToBin(rule.version_id),
        settings_version_id: settingsRow ? settingsRow.version_id : null,
        reason: 'appointment_completed',
        occurred_at: occurredAt,
      })
      .execute();

    return 'projected';
  });
}

function reasonForPaymentEvent(eventType: string): string {
  switch (eventType) {
    case 'payments.payment.approved.v1':
      return 'payment_approved';
    case 'payments.payment.on_site_recorded.v1':
      return 'on_site_recorded';
    case 'payments.payment.voided.v1':
      return 'payment_voided';
    case 'payments.refund.succeeded.v1':
      return 'refund_succeeded';
    case 'payments.chargeback.lost.v1':
      return 'chargeback_lost';
    default:
      return eventType.slice(0, 64);
  }
}

export async function projectPaymentEvent(
  tdb: Kysely<WorkforceTenantDb>,
  env: Envelope,
): Promise<'projected' | 'reversed' | 'duplicate' | 'ignored' | 'no_earning'> {
  const isConfirm =
    env.event_type === 'payments.payment.approved.v1' ||
    env.event_type === 'payments.payment.on_site_recorded.v1';
  const isReversal =
    env.event_type === 'payments.refund.succeeded.v1' ||
    env.event_type === 'payments.payment.voided.v1' ||
    env.event_type === 'payments.chargeback.lost.v1';

  // D68: chargeback aberto ou ganho não desconta comissão.
  if (!isConfirm && !isReversal) {
    await tdb.transaction().execute(async (tx) => {
      await claimInbox(tx, PAYMENTS_CONSUMER, env.event_id);
    });
    return 'ignored';
  }

  const data = (env.data ?? {}) as Record<string, unknown>;
  const appointmentId = data.appointment_id;
  if (!isUuid(appointmentId)) return 'ignored';
  const paymentMoney = readPaymentAmount(data);
  if (!paymentMoney) return 'ignored';

  const occurredAt = new Date(env.occurred_at);

  return tdb.transaction().execute(async (tx) => {
    if (!(await claimInbox(tx, PAYMENTS_CONSUMER, env.event_id))) return 'duplicate';

    const baseEntry = await tx
      .selectFrom('workforce_commission_entry')
      .selectAll()
      .where('appointment_id', '=', uuidToBin(appointmentId))
      .where('kind', '=', 'earning')
      .where('status', '=', 'estimated')
      .orderBy('created_at', 'asc')
      .executeTakeFirst();

    if (!baseEntry) return 'no_earning';

    const rateBps = Number(baseEntry.rate_bps);
    const commissionCents = (paymentMoney.cents * BigInt(rateBps)) / 10_000n;
    if (commissionCents <= 0n) return 'ignored';

    const entryId = uuidV5('workforce:commission-entry', env.event_id);
    await tx
      .insertInto('workforce_commission_entry')
      .values({
        entry_id: uuidToBin(entryId),
        professional_id: baseEntry.professional_id,
        business_id: baseEntry.business_id,
        branch_id: baseEntry.branch_id,
        appointment_id: uuidToBin(appointmentId),
        service_id: baseEntry.service_id,
        kind: isReversal ? 'reversal' : 'earning',
        status: isReversal ? 'reversed' : 'confirmed',
        base_cents: paymentMoney.cents,
        amount_cents: isReversal ? -commissionCents : commissionCents,
        currency: paymentMoney.currency,
        rate_bps: rateBps,
        rule_version_id: baseEntry.rule_version_id,
        settings_version_id: baseEntry.settings_version_id,
        reason: reasonForPaymentEvent(env.event_type),
        occurred_at: occurredAt,
      })
      .execute();

    return isReversal ? 'reversed' : 'projected';
  });
}

export function commissionSchedulingConsumer(spaces: () => WorkforceSpaces) {
  return {
    topology: commissionSchedulingTopology,
    async handle(_globalDb: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      return projectAppointmentCompleted(spaces().tenant(env.tenant_id), env);
    },
  };
}

export function commissionPaymentsConsumer(spaces: () => WorkforceSpaces) {
  return {
    topology: commissionPaymentsTopology,
    async handle(_globalDb: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      return projectPaymentEvent(spaces().tenant(env.tenant_id), env);
    },
  };
}

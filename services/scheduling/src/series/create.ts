import { InvalidRecurrenceRule, validateRule, type Frequency, type MonthPosition, type RecurrenceRule, type SeriesEnds } from '@koovela/domain-recurrence';
import { localPartsOf, weekdayIsoOf } from '@koovela/domain-time-grid';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { SchedulingPorts } from '../clients/index.ts';
import { auditAction, reachesBranch, type Caller } from '../context.ts';
import type { SchedulingTenantDb, SeriesPaymentMode } from '../db.ts';
import { publishSeriesEvent, recordSeriesChange, type SeriesActor } from './events.ts';
import { materializeSeries, type MaterializerDeps } from './materializer.ts';
import { getSeriesView, type SeriesView } from './view.ts';

/** No máximo 3 séries não encerradas por consumidor e negócio (REQ-SER-005). */
export const MAX_ACTIVE_SERIES = 3;

export interface SeriesRuleInput {
  readonly frequency: Frequency;
  /** 1–4 ou `last`; validada pelo schema do contrato e pela regra pura. */
  readonly month_position?: number | 'last' | undefined;
  readonly ends: 'after_n' | 'on_date' | 'never';
  readonly after_n?: number | undefined;
  readonly on_date?: string | undefined;
  readonly payment_mode: SeriesPaymentMode;
  readonly package_account_id?: string | undefined;
  readonly authorize_auto_charge?: boolean | undefined;
}

export type SeriesCreator =
  | { readonly kind: 'consumer'; readonly consumerId: string }
  | { readonly kind: 'staff'; readonly caller: Caller };

export interface CreateSeriesInput {
  readonly tenantId: string;
  readonly appointmentId: string;
  readonly creator: SeriesCreator;
  readonly rule: SeriesRuleInput;
  readonly correlationId: string;
}

type AppointmentRow = SchedulingTenantDb['scheduling_appointment'];

/** Posição do dia da semana no mês (1–4; a 5ª vira `last`, que existe em todo mês). */
export function monthPositionOf(localDate: string): MonthPosition {
  const pos = Math.ceil(Number(localDate.slice(8, 10)) / 7);
  return pos >= 5 ? 'last' : (pos as MonthPosition);
}

function endsOf(rule: SeriesRuleInput): SeriesEnds {
  if (rule.ends === 'after_n') {
    if (rule.after_n === undefined) throw new AppError('series.invalid_rule', 422);
    return { kind: 'after_n', count: rule.after_n };
  }
  if (rule.ends === 'on_date') {
    if (!rule.on_date) throw new AppError('series.invalid_rule', 422);
    return { kind: 'on_date', date: rule.on_date };
  }
  return { kind: 'never' };
}

const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * Cria a série a partir de um agendamento confirmado (spec 013, T013; REQ-SER-001..005):
 * - consumidor (se o negócio permitir, REQ-SER-002) ou equipe da filial;
 * - regra versionada com âncora na data e no horário locais do agendamento de origem, que é a ocorrência 1;
 * - forma de pagamento (REQ-SER-003): sinal exige a autorização de cobrança recorrente do cartão salvo (012);
 *   com política que exige sinal, o consumidor não pode escolher "no local"; pacote exige a conta de saldo;
 * - no máximo 3 séries não encerradas por consumidor e negócio, sem duas no mesmo dia e horário (REQ-SER-005),
 *   contadas com a linha do contador do consumidor travada (`FOR UPDATE`), o que serializa pedidos simultâneos;
 * - materializa as próximas ocorrências até haver 4 futuras (REQ-SER-010).
 */
export async function createSeries(deps: MaterializerDeps, input: CreateSeriesInput): Promise<SeriesView> {
  const now = deps.now?.() ?? new Date();
  const tenant = deps.tenant;
  const appt = (await tenant
    .selectFrom('scheduling_appointment')
    .selectAll()
    .where('appointment_id', '=', uuidToBin(input.appointmentId))
    .executeTakeFirst()) as AppointmentRow | undefined;
  if (!appt) throw new AppError('scheduling.appointment_not_found', 404);

  const consumerId = binToUuid(appt.consumer_id);
  const branchId = binToUuid(appt.branch_id);
  const businessId = binToUuid(appt.business_id);
  if (input.creator.kind === 'consumer' && input.creator.consumerId !== consumerId) {
    throw new AppError('scheduling.appointment_not_found', 404);
  }
  if (input.creator.kind === 'staff' && !reachesBranch(input.creator.caller, branchId)) {
    throw new AppError('authz.forbidden', 403);
  }
  if (appt.state !== 'CONFIRMADO' || appt.origin === 'series') throw new AppError('series.origin_not_eligible', 409);

  const settings = await tenant
    .selectFrom('scheduling_series_settings')
    .select(['consumer_create_allowed'])
    .where('business_id', '=', appt.business_id)
    .executeTakeFirst();
  if (input.creator.kind === 'consumer' && settings && !settings.consumer_create_allowed) {
    throw new AppError('series.consumer_creation_disabled', 403);
  }

  // Regra em hora local da filial, ancorada no agendamento de origem.
  const startAt = new Date(appt.start_at);
  const lp = localPartsOf(startAt, appt.timezone);
  const anchorDate = `${lp.year}-${pad(lp.month)}-${pad(lp.day)}`;
  const localTime = `${pad(lp.hour)}:${pad(lp.minute)}`;
  const monthPosition =
    input.rule.frequency === 'monthly_by_weekday_position' ? ((input.rule.month_position as MonthPosition | undefined) ?? monthPositionOf(anchorDate)) : null;
  const rule: RecurrenceRule = { anchorDate, localTime, frequency: input.rule.frequency, monthPosition, ends: endsOf(input.rule), timeZone: appt.timezone };
  try {
    validateRule(rule);
  } catch (e) {
    if (e instanceof InvalidRecurrenceRule) throw new AppError('series.invalid_rule', 422);
    throw e;
  }

  const cardRef = await paymentGate(deps.ports, input, appt, { tenantId: input.tenantId, consumerId, businessId, branchId });

  const seriesId = newId();
  const ruleVersionId = newId();
  const actor: SeriesActor =
    input.creator.kind === 'consumer'
      ? { kind: 'consumer', accountId: input.creator.consumerId }
      : { kind: 'staff', accountId: input.creator.caller.accountId };
  const weekday = weekdayIsoOf(anchorDate);

  await tenant.transaction().execute(async (trx) => {
    // Trava por consumidor e negócio: pedidos simultâneos da 4ª série são serializados.
    await trx
      .insertInto('scheduling_consumer_future_counter')
      .values({ business_id: appt.business_id, consumer_id: appt.consumer_id, future_count: 0 })
      .ignore()
      .execute();
    await trx
      .selectFrom('scheduling_consumer_future_counter')
      .select('future_count')
      .where('business_id', '=', appt.business_id)
      .where('consumer_id', '=', appt.consumer_id)
      .forUpdate()
      .executeTakeFirst();

    const open = await trx
      .selectFrom('scheduling_series as s')
      .innerJoin('scheduling_series_rule_version as v', 'v.series_id', 's.series_id')
      .select(['s.series_id', 's.origin_appointment_id', 'v.weekday', 'v.local_time'])
      .where('s.business_id', '=', appt.business_id)
      .where('s.consumer_id', '=', appt.consumer_id)
      .where('s.state', '<>', 'ended')
      .execute();
    if (open.some((o) => Buffer.compare(o.origin_appointment_id, appt.appointment_id) === 0)) {
      throw new AppError('series.already_exists', 409);
    }
    if (new Set(open.map((o) => binToUuid(o.series_id))).size >= MAX_ACTIVE_SERIES) {
      throw new AppError('series.limit_reached', 409);
    }
    if (open.some((o) => o.weekday === weekday && o.local_time === localTime)) throw new AppError('series.overlap', 409);

    await trx
      .insertInto('scheduling_series')
      .values({
        series_id: uuidToBin(seriesId),
        business_id: appt.business_id,
        branch_id: appt.branch_id,
        consumer_id: appt.consumer_id,
        origin_appointment_id: appt.appointment_id,
        payment_mode: input.rule.payment_mode,
        package_account_id: input.rule.package_account_id ? uuidToBin(input.rule.package_account_id) : null,
        card_authorization_ref: cardRef,
        state: 'active',
        paused_from: null,
        paused_until: null,
        consecutive_no_shows: 0,
        end_reason: null,
        created_by: uuidToBin(actor.accountId!),
        created_by_kind: input.creator.kind,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await trx
      .insertInto('scheduling_series_rule_version')
      .values({
        rule_version_id: uuidToBin(ruleVersionId),
        series_id: uuidToBin(seriesId),
        valid_from_sequence: 1,
        item_kind: appt.item_kind,
        item_id: appt.item_id,
        professional_id: appt.professional_id,
        anchor_date: anchorDate,
        local_time: localTime,
        weekday,
        frequency: input.rule.frequency,
        month_position: monthPosition === null ? null : (String(monthPosition) as '1' | '2' | '3' | '4' | 'last'),
        ends: input.rule.ends,
        end_value: input.rule.ends === 'after_n' ? String(input.rule.after_n) : input.rule.ends === 'on_date' ? input.rule.on_date! : null,
        timezone: appt.timezone,
        created_at: now,
      })
      .execute();
    // O agendamento de origem é a ocorrência 1, já materializada.
    await trx
      .insertInto('scheduling_series_occurrence')
      .values({
        series_id: uuidToBin(seriesId),
        sequence: 1,
        rule_version_id: uuidToBin(ruleVersionId),
        planned_start: startAt,
        state: 'materialized',
        appointment_id: appt.appointment_id,
        has_own_time: false,
        conflict_alternatives: null,
        conflict_deadline: null,
        skip_reason: null,
        updated_at: now,
      })
      .execute();
    await recordSeriesChange(trx, actor, { seriesId, kind: 'create', newRuleVersionId: ruleVersionId, fromSequence: 1, at: now });
    await publishSeriesEvent(
      trx,
      'scheduling.series.created.v1',
      { seriesId, consumerId, state: 'active', ruleVersionId },
      { tenantId: input.tenantId, correlationId: input.correlationId, actor },
    );
    if (input.creator.kind === 'staff') {
      await auditAction(trx, input.creator.caller, {
        action: 'scheduling.series.create',
        target: { type: 'series', id: seriesId },
        tenantId: input.tenantId,
        details: { branch_id: branchId, frequency: input.rule.frequency, payment_mode: input.rule.payment_mode },
      });
    }
  });

  await materializeSeries(deps, { tenantId: input.tenantId, seriesId, correlationId: input.correlationId });
  return (await getSeriesView(tenant, seriesId))!;
}

async function paymentGate(
  ports: SchedulingPorts,
  input: CreateSeriesInput,
  appt: AppointmentRow,
  ids: { readonly tenantId: string; readonly consumerId: string; readonly businessId: string; readonly branchId: string },
): Promise<string | null> {
  const mode = input.rule.payment_mode;
  if (mode === 'package') {
    if (!input.rule.package_account_id) throw new AppError('series.package_required', 422);
    return null;
  }
  if (mode === 'deposit_per_occurrence') {
    if (input.rule.authorize_auto_charge !== true) throw new AppError('series.auto_charge_consent_required', 422);
    const consent = await ports.payments?.getRecurringConsent?.({ tenantId: ids.tenantId, consumerId: ids.consumerId });
    if (!consent) throw new AppError('series.auto_charge_consent_required', 422);
    return consent.saved_card_id;
  }
  // "No local": quando a política exige sinal, o consumidor precisa escolher sinal ou pacote (REQ-SER-003).
  if (input.creator.kind === 'consumer') {
    const policy = await ports.policy?.getActivePolicyVersion?.({
      tenantId: ids.tenantId,
      businessId: ids.businessId,
      branchId: ids.branchId,
      itemKind: appt.item_kind,
      itemId: binToUuid(appt.item_id),
      at: new Date(appt.start_at),
    });
    if (policy?.requires_payment) throw new AppError('series.payment_required', 422);
  }
  return null;
}

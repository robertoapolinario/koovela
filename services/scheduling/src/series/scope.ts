import { evaluatePolicy } from '@koovela/domain-policy';
import { InvalidRecurrenceRule, expand, rebaseRule, utcToLocal } from '@koovela/domain-recurrence';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { cancelAppointment } from '../appointments/cancel.ts';
import { rescheduleAppointment } from '../appointments/reschedule.ts';
import type { SchedulingTenantDb, SeriesScope } from '../db.ts';
import { actorUuid } from '../events.ts';
import type { Kysely, Transaction } from 'kysely';
import { getNoShowCounter } from '../policy/counter.ts';
import { getActivePolicyVersionAt, getPolicyVersionById } from '../policy/versions.ts';
import { assertCanAct, type OccurrenceActor } from './choose-alternative.ts';
import { alternativesOf, CONFLICT_DEADLINE_MS, isConflict, refreshAlternatives } from './conflicts.ts';
import { publishSeriesEvent, recordSeriesChange, type SeriesActor } from './events.ts';
import { bookOccurrence, countsAsFuture, projectAppointment, type MaterializerDeps } from './materializer.ts';
import { ruleOf, versionFor, type RuleVersionRow } from './rule.ts';
import { planScope, ScopeError, type PlanOccurrence } from './scope-plan.ts';
import { getSeriesView, type SeriesView } from './view.ts';

export interface ChangeScopeInput {
  readonly tenantId: string;
  readonly seriesId: string;
  readonly sequence: number;
  readonly action: 'reschedule' | 'cancel';
  readonly scope: SeriesScope;
  /** Novo início (remarcar). */
  readonly start?: string | undefined;
  readonly professionalId?: string | undefined;
  /** Padrão `true`: ocorrência com horário próprio fica como está numa mudança maior (REQ-SER-033). */
  readonly keepOwnTime?: boolean | undefined;
  /** Ciente do total de multas mostrado antes (REQ-SER-032). */
  readonly feesAck?: boolean | undefined;
  /** Troca de profissional a partir de uma vez (REQ-SER-042): grava `transfer_professional` e o evento próprio. */
  readonly transfer?: boolean | undefined;
  readonly actor: OccurrenceActor;
  readonly correlationId: string;
}

const SERIES_REASON = 'Mudança da série';
/** Mudança de uma vez só: não há evento de série, então o aviso ao consumidor sai do próprio agendamento (011). */
const OCCURRENCE_REASON = 'Mudança de uma vez da série';
const reasonFor = (scope: SeriesScope): string => (scope === 'this' ? OCCURRENCE_REASON : SERIES_REASON);

/**
 * Mudança de ocorrências com alcance explícito (spec 013, T024; research R5; REQ-SER-030 a 034):
 * - remarcar `this` usa a remarcação da 009 e marca horário próprio;
 * - remarcar `this_and_following`/`whole_series` grava uma nova versão da regra a partir da sequência
 *   e reserva de novo cada futura alcançada pela 008; a que não couber fica `in_conflict` (REQ-SER-031);
 * - cancelar usa o cancelamento da 009 em cada ocorrência alcançada; alcance maior encerra a série
 *   (`manual`) para nada novo ser criado, e pede ciência do total de multas da política congelada de
 *   cada ocorrência quando houver (REQ-SER-032);
 * - passadas nunca mudam; toda mudança entra em `scheduling_series_change` e vira evento (REQ-SER-034).
 */
export async function changeOccurrences(deps: MaterializerDeps, input: ChangeScopeInput): Promise<SeriesView> {
  const now = deps.now?.() ?? new Date();
  const seriesBin = uuidToBin(input.seriesId);
  const series = await deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', seriesBin).executeTakeFirst();
  if (!series) throw new AppError('series.not_found', 404);
  assertCanAct(input.actor, binToUuid(series.consumer_id), binToUuid(series.branch_id));
  if (series.state === 'ended') throw new AppError('series.not_active', 409);

  const rows = await deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.sequence', 'o.planned_start', 'o.state', 'o.has_own_time', 'o.appointment_id', 'o.rule_version_id', 'a.state as appointment_state'])
    .where('o.series_id', '=', seriesBin)
    .orderBy('o.sequence')
    .execute();
  // Ocorrência com agendamento já cancelado ou remarcado fora da série não entra em mudança nova.
  const live = rows.filter((r) => countsAsFuture(r.state, r.appointment_state));
  const plan = (() => {
    try {
      return planScope(
        live.map<PlanOccurrence>((r) => ({ sequence: r.sequence, plannedStart: new Date(r.planned_start), state: r.state, hasOwnTime: Boolean(r.has_own_time) })),
        { sequence: input.sequence, scope: input.scope, keepOwnTime: input.keepOwnTime ?? true, now },
      );
    } catch (err) {
      if (err instanceof ScopeError) throw new AppError(err.code, err.code === 'series.occurrence_not_found' ? 404 : 409);
      throw err;
    }
  })();
  const targets = live.filter((r) => plan.sequences.includes(r.sequence));
  const actor: SeriesActor =
    input.actor.kind === 'consumer' ? { kind: 'consumer', accountId: input.actor.consumerId } : { kind: 'staff', accountId: input.actor.caller.accountId };

  if (input.action === 'cancel') {
    await cancelScope(deps, input, { series, targets, plan, actor, now });
  } else {
    if (!input.start) throw new AppError('validation.failed', 400);
    await rescheduleScope(deps, input, { series, targets, plan, actor, now, start: new Date(input.start) });
  }
  return (await getSeriesView(deps.tenant, input.seriesId))!;
}

type SeriesRow = SchedulingTenantDb['scheduling_series'];

export interface Target {
  readonly sequence: number;
  readonly planned_start: Date;
  readonly state: 'planned' | 'materialized' | 'in_conflict' | 'skipped';
  readonly appointment_id: Buffer | null;
  readonly rule_version_id: Buffer;
}

export interface Ctx {
  readonly series: SeriesRow;
  readonly targets: readonly Target[];
  readonly plan: { readonly fromSequence: number };
  readonly actor: SeriesActor;
  readonly now: Date;
}

/** Total de multas que o consumidor pagaria ao cancelar estas ocorrências agora (política congelada de cada uma). */
export async function cancelFeesCents(deps: MaterializerDeps, appointmentIds: readonly Buffer[], now: Date): Promise<bigint> {
  let total = 0n;
  for (const id of appointmentIds) {
    const appt = await deps.tenant.selectFrom('scheduling_appointment').selectAll().where('appointment_id', '=', id).executeTakeFirst();
    if (!appt || appt.state !== 'CONFIRMADO') continue;
    const frozen = (typeof appt.frozen === 'string' ? JSON.parse(appt.frozen) : appt.frozen) as { policy_version_id?: string | null } | null;
    const businessId = binToUuid(appt.business_id);
    const version = frozen?.policy_version_id
      ? await getPolicyVersionById(deps.tenant, frozen.policy_version_id)
      : await getActivePolicyVersionAt(deps.tenant, businessId, now);
    if (!version) continue;
    const counter = await getNoShowCounter(deps.tenant, businessId, binToUuid(appt.consumer_id), now);
    const ev = evaluatePolicy(
      version,
      {
        appointment_id: binToUuid(appt.appointment_id),
        service_id: binToUuid(appt.item_id),
        consumer_id: binToUuid(appt.consumer_id),
        start_at: new Date(appt.start_at),
        price_cents: BigInt(appt.price_snapshot_cents),
        deposit_paid_cents: 0n,
        reschedule_count: 0,
        is_package: false,
        is_health: false,
        health_deposit_cents: null,
      },
      now,
      { no_show_count_12m: counter.count_12m, has_recent_no_show_90d: counter.has_recent_90d, is_new_consumer: false },
      'cancel',
    );
    total += ev.consequence.fee_cents;
  }
  return total;
}

export async function cancelScope(deps: MaterializerDeps, input: ChangeScopeInput, ctx: Ctx): Promise<void> {
  const appointments = ctx.targets.filter((t) => t.state === 'materialized' && t.appointment_id).map((t) => t.appointment_id!);
  // Cancelamento pelo estabelecimento não gera multa ao consumidor (009/010).
  if (input.actor.kind === 'consumer' && input.feesAck !== true) {
    const total = await cancelFeesCents(deps, appointments, ctx.now);
    if (total > 0n) throw new AppError('series.fees_ack_required', 409, { vars: { amount: `R$ ${(Number(total) / 100).toFixed(2).replace('.', ',')}` } });
  }

  for (const t of ctx.targets) {
    if (t.state === 'materialized' && t.appointment_id) {
      await cancelAppointment(cancelDeps(deps), {
        appointmentId: binToUuid(t.appointment_id),
        actorType: input.actor.kind,
        actorId: input.actor.kind === 'consumer' ? input.actor.consumerId : input.actor.caller.accountId,
        tenantId: input.tenantId,
        caller: input.actor.kind === 'staff' ? input.actor.caller : undefined,
        reason: reasonFor(input.scope),
        correlationId: input.correlationId,
      });
    } else {
      // Em conflito ou planejada: não há agendamento; a vez sai da série sem custo.
      await deps.tenant
        .updateTable('scheduling_series_occurrence')
        .set({ state: 'skipped', skip_reason: 'conflict_unresolved', conflict_alternatives: null, updated_at: ctx.now })
        .where('series_id', '=', ctx.series.series_id)
        .where('sequence', '=', t.sequence)
        .where('state', 'in', ['in_conflict', 'planned'])
        .execute();
    }
  }

  const ends = input.scope !== 'this';
  await deps.tenant.transaction().execute(async (trx) => {
    if (ends) {
      await trx
        .updateTable('scheduling_series')
        .set({ state: 'ended', end_reason: 'manual', updated_at: ctx.now })
        .where('series_id', '=', ctx.series.series_id)
        .where('state', '<>', 'ended')
        .execute();
    }
    await recordSeriesChange(trx, ctx.actor, { seriesId: input.seriesId, kind: ends ? 'end' : 'cancel', scope: input.scope, fromSequence: input.sequence, at: ctx.now });
    if (ends) {
      const version = await currentVersion(trx, ctx.series.series_id);
      await publishSeriesEvent(
        trx,
        'scheduling.series.ended.v1',
        { seriesId: input.seriesId, consumerId: binToUuid(ctx.series.consumer_id), state: 'ended', scope: input.scope, ruleVersionId: binToUuid(version.rule_version_id) },
        { tenantId: input.tenantId, correlationId: input.correlationId, actor: ctx.actor },
      );
    }
  });
}

async function rescheduleScope(deps: MaterializerDeps, input: ChangeScopeInput, ctx: Ctx & { readonly start: Date }): Promise<void> {
  if (Number.isNaN(ctx.start.getTime())) throw new AppError('validation.failed', 400);
  const versions = (await deps.tenant
    .selectFrom('scheduling_series_rule_version')
    .selectAll()
    .where('series_id', '=', ctx.series.series_id)
    .execute()) as RuleVersionRow[];
  const base = versionFor(versions, ctx.plan.fromSequence)!;

  if (input.scope === 'this') {
    const t = ctx.targets[0]!;
    await moveOccurrence(deps, input, ctx, t, base, ctx.start, input.professionalId ?? null, true);
    await recordSeriesChange(deps.tenant, ctx.actor, { seriesId: input.seriesId, kind: 'reschedule', scope: 'this', fromSequence: t.sequence, at: ctx.now });
    return;
  }

  // Nova versão da regra a partir da sequência, com a data e o horário locais do novo início.
  const local = utcToLocal(ctx.start, base.timezone);
  let rule;
  try {
    rule = rebaseRule(ruleOf(base), ctx.plan.fromSequence, local.date, local.time);
  } catch (err) {
    if (err instanceof InvalidRecurrenceRule) throw new AppError('series.invalid_rule', 422);
    throw err;
  }
  const newVersionId = newId();
  const weekday = ((new Date(`${local.date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
  const newVersion: RuleVersionRow = {
    ...base,
    rule_version_id: uuidToBin(newVersionId),
    valid_from_sequence: ctx.plan.fromSequence,
    anchor_date: rule.anchorDate,
    local_time: rule.localTime,
    weekday,
    month_position: rule.monthPosition === null || rule.monthPosition === undefined ? null : (String(rule.monthPosition) as RuleVersionRow['month_position']),
    professional_id: input.professionalId ? uuidToBin(input.professionalId) : base.professional_id,
    created_at: ctx.now,
  };
  await deps.tenant.transaction().execute(async (trx) => {
    await trx.insertInto('scheduling_series_rule_version').values(newVersion).execute();
    if (input.professionalId && !(base.professional_id && base.professional_id.equals(newVersion.professional_id!))) {
      // Outro profissional: o término do vínculo do anterior deixa de valer para a série (REQ-SER-042).
      await trx.updateTable('scheduling_series').set({ professional_ends_on: null }).where('series_id', '=', ctx.series.series_id).execute();
    }
    await recordSeriesChange(trx, ctx.actor, {
      seriesId: input.seriesId,
      kind: input.transfer ? 'transfer_professional' : 'reschedule',
      scope: input.scope,
      fromSequence: ctx.plan.fromSequence,
      previousRuleVersionId: binToUuid(base.rule_version_id),
      newRuleVersionId: newVersionId,
      at: ctx.now,
    });
    await publishSeriesEvent(
      trx,
      input.transfer ? 'scheduling.series.professional_transferred.v1' : 'scheduling.series.rule_changed.v1',
      { seriesId: input.seriesId, consumerId: binToUuid(ctx.series.consumer_id), state: ctx.series.state, scope: input.scope, ruleVersionId: newVersionId },
      { tenantId: input.tenantId, correlationId: input.correlationId, actor: ctx.actor },
    );
  });

  for (const t of ctx.targets) {
    const [occ] = expand(rule, t.sequence, 1);
    if (!occ) continue;
    const professionalId = newVersion.professional_id ? binToUuid(newVersion.professional_id) : null;
    await moveOccurrence(deps, input, ctx, t, newVersion, occ.startUtc, professionalId, false);
  }
}

/**
 * Leva uma ocorrência para outro início: com agendamento, pela remarcação da 009 (a nova reserva é
 * protegida pela 008); sem agendamento (em conflito), tenta reservar. Se não couber, a ocorrência fica
 * `in_conflict` com alternativas e o agendamento antigo é cancelado, para a agenda não manter o
 * horário que a série deixou (REQ-SER-031). "Só esta" não cancela nada: devolve o conflito da 008.
 */
async function moveOccurrence(
  deps: MaterializerDeps,
  input: ChangeScopeInput,
  ctx: Ctx,
  t: Target,
  version: RuleVersionRow,
  start: Date,
  professionalId: string | null,
  ownTime: boolean,
): Promise<void> {
  const series = ctx.series;
  if (t.state === 'materialized' && t.appointment_id) {
    try {
      const moved = await rescheduleAppointment(rescheduleDeps(deps), {
        appointmentId: binToUuid(t.appointment_id),
        actorType: input.actor.kind,
        actorId: input.actor.kind === 'consumer' ? input.actor.consumerId : input.actor.caller.accountId,
        tenantId: input.tenantId,
        caller: input.actor.kind === 'staff' ? input.actor.caller : undefined,
        startIso: start.toISOString(),
        professionalId,
        reason: reasonFor(input.scope),
        correlationId: input.correlationId,
      });
      await deps.tenant
        .updateTable('scheduling_series_occurrence')
        .set({ appointment_id: uuidToBin(moved.appointment_id), planned_start: start, rule_version_id: version.rule_version_id, has_own_time: ownTime, updated_at: ctx.now })
        .where('series_id', '=', series.series_id)
        .where('sequence', '=', t.sequence)
        .execute();
      return;
    } catch (err) {
      if (!isConflict(err) || ownTime) throw err;
      await cancelAppointment(cancelDeps(deps), {
        appointmentId: binToUuid(t.appointment_id),
        actorType: 'staff',
        actorId: actorUuid('scheduling-series'),
        tenantId: input.tenantId,
        reason: SERIES_REASON,
        correlationId: input.correlationId,
      });
      await markConflict(deps, series.series_id, t.sequence, version, start, alternativesOf(err), ctx.now);
      return;
    }
  }

  // Sem agendamento: grava o novo horário e tenta reservar.
  await deps.tenant
    .updateTable('scheduling_series_occurrence')
    .set({ planned_start: start, rule_version_id: version.rule_version_id, conflict_deadline: new Date(start.getTime() - CONFLICT_DEADLINE_MS), updated_at: ctx.now })
    .where('series_id', '=', series.series_id)
    .where('sequence', '=', t.sequence)
    .execute();
  try {
    const booked = await deps.tenant.transaction().execute((trx) =>
      bookOccurrence(deps, trx, {
        tenantId: input.tenantId,
        series,
        version,
        sequence: t.sequence,
        start,
        professionalId,
        correlationId: input.correlationId,
        now: ctx.now,
        hasOwnTime: ownTime,
        actor: ctx.actor,
      }),
    );
    await projectAppointment(deps, input.tenantId, binToUuid(series.consumer_id), booked.row, booked.appointmentId, booked.professionalName).catch(() => undefined);
  } catch (err) {
    if (!isConflict(err)) throw err;
    await refreshAlternatives(deps.tenant, { seriesBin: series.series_id, sequence: t.sequence, alternatives: alternativesOf(err), now: ctx.now });
    if (ownTime) throw err;
  }
}

async function markConflict(
  deps: MaterializerDeps,
  seriesBin: Buffer,
  sequence: number,
  version: RuleVersionRow,
  start: Date,
  alternatives: ReturnType<typeof alternativesOf>,
  now: Date,
): Promise<void> {
  await deps.tenant
    .updateTable('scheduling_series_occurrence')
    .set({
      state: 'in_conflict',
      appointment_id: null,
      planned_start: start,
      rule_version_id: version.rule_version_id,
      has_own_time: false,
      conflict_alternatives: JSON.stringify(alternatives),
      conflict_deadline: new Date(start.getTime() - CONFLICT_DEADLINE_MS),
      updated_at: now,
    })
    .where('series_id', '=', seriesBin)
    .where('sequence', '=', sequence)
    .execute();
}

export async function currentVersion(db: Kysely<SchedulingTenantDb> | Transaction<SchedulingTenantDb>, seriesBin: Buffer): Promise<RuleVersionRow> {
  return (await db
    .selectFrom('scheduling_series_rule_version')
    .selectAll()
    .where('series_id', '=', seriesBin)
    .orderBy('valid_from_sequence', 'desc')
    .limit(1)
    .executeTakeFirstOrThrow()) as RuleVersionRow;
}

export const cancelDeps = (deps: MaterializerDeps) => ({
  tenantFor: () => deps.tenant,
  projections: deps.projections,
  ports: deps.ports,
  cache: deps.cache,
  now: deps.now,
});

const rescheduleDeps = (deps: MaterializerDeps) => ({ ...cancelDeps(deps), getRedis: deps.getRedis });

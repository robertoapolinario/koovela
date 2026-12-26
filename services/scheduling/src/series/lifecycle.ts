import { localToUtc, utcToLocal } from '@koovela/domain-recurrence';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { cancelAppointment } from '../appointments/cancel.ts';
import type { SchedulingTenantDb, SeriesChangeKind, SeriesEndReason, SeriesState } from '../db.ts';
import { actorUuid, requestUuid } from '../events.ts';
import { seriesOccurrencesTotal } from '../metrics.ts';
import type { Kysely, Transaction } from 'kysely';
import { assertCanAct, type OccurrenceActor } from './choose-alternative.ts';
import { publishOccurrenceEvent, publishSeriesEvent, recordSeriesChange, type SeriesActor, type SeriesEventType } from './events.ts';
import { countsAsFuture, materializeSeries, type MaterializerDeps } from './materializer.ts';
import { cancelDeps, changeOccurrences, currentVersion } from './scope.ts';
import { canEndWithoutFees } from './price-change-notice.ts';
import { getSeriesView, type SeriesView } from './view.ts';

/** Pausa de até 90 dias (REQ-SER-040). */
export const MAX_PAUSE_DAYS = 90;
const DAY_MS = 86_400_000;
const LIFECYCLE_REASON = 'Pausa da série';

/** Quem muda o ciclo de vida: consumidor, equipe ou o próprio sistema (jobs e consumidores de eventos). */
export type LifecycleActor = OccurrenceActor | { readonly kind: 'system' };

interface LifecycleInput {
  readonly tenantId: string;
  readonly seriesId: string;
  readonly actor: LifecycleActor;
  readonly correlationId: string;
}

type SeriesRow = SchedulingTenantDb['scheduling_series'];

const seriesActorOf = (a: LifecycleActor): SeriesActor =>
  a.kind === 'system' ? { kind: 'system' } : a.kind === 'consumer' ? { kind: 'consumer', accountId: a.consumerId } : { kind: 'staff', accountId: a.caller.accountId };

async function loadFor(deps: MaterializerDeps, input: LifecycleInput): Promise<SeriesRow> {
  const series = await deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', uuidToBin(input.seriesId)).executeTakeFirst();
  if (!series) throw new AppError('series.not_found', 404);
  if (input.actor.kind !== 'system') assertCanAct(input.actor, binToUuid(series.consumer_id), binToUuid(series.branch_id));
  return series;
}

interface TransitionTarget {
  readonly state: SeriesState;
  readonly from: readonly SeriesState[];
  readonly kind: SeriesChangeKind;
  readonly event: SeriesEventType;
  readonly now: Date;
}

interface TransitionExtra {
  readonly paused_from?: Date | null;
  readonly paused_until?: Date | null;
  readonly end_reason?: SeriesEndReason | null;
  readonly consecutive_no_shows?: number;
}

/** Muda o estado, grava a mudança e publica o evento na mesma transação; `from` protege contra corrida. */
async function transition(deps: MaterializerDeps, series: SeriesRow, input: LifecycleInput, to: TransitionTarget, extra: TransitionExtra = {}): Promise<boolean> {
  return deps.tenant.transaction().execute((trx) => transitionIn(trx, series, input, to, extra));
}

/** `transition` na transação do chamador. */
async function transitionIn(trx: Transaction<SchedulingTenantDb>, series: SeriesRow, input: LifecycleInput, to: TransitionTarget, extra: TransitionExtra = {}): Promise<boolean> {
  const r = await trx
    .updateTable('scheduling_series')
    .set({ state: to.state, updated_at: to.now, ...extra })
    .where('series_id', '=', series.series_id)
    .where('state', 'in', [...to.from])
    .executeTakeFirst();
  if (Number(r.numUpdatedRows) === 0) return false;
  const actor = seriesActorOf(input.actor);
  await recordSeriesChange(trx, actor, { seriesId: input.seriesId, kind: to.kind, at: to.now });
  const version = await currentVersion(trx, series.series_id);
  await publishSeriesEvent(
    trx,
    to.event,
    { seriesId: input.seriesId, consumerId: binToUuid(series.consumer_id), state: to.state, ruleVersionId: binToUuid(version.rule_version_id) },
    { tenantId: input.tenantId, correlationId: input.correlationId, actor },
  );
  return true;
}

const SYSTEM: LifecycleActor = { kind: 'system' };

/**
 * Pacote esgotado ou consentimento de cobrança revogado (T044; REQ-SER-003/044): a série ativa espera o
 * consumidor escolher outra forma de pagamento. As vezes já criadas ficam como estão.
 */
export async function awaitPayment(deps: MaterializerDeps, series: SeriesRow, input: { readonly tenantId: string; readonly correlationId: string }): Promise<boolean> {
  const now = deps.now?.() ?? new Date();
  return transition(
    deps,
    series,
    { ...input, seriesId: binToUuid(series.series_id), actor: SYSTEM },
    { state: 'awaiting_payment', from: ['active'], kind: 'await_payment', event: 'scheduling.series.awaiting_payment.v1', now },
  );
}

/**
 * Conta do consumidor excluída (T044; edge case da spec 013): encerra as séries dele com
 * `consumer_deleted` na transação que cancela os agendamentos, antes do cancelamento, para que nenhuma vez
 * nova seja criada. As vezes futuras sem agendamento saem da série.
 */
export async function endSeriesOfDeletedConsumer(
  trx: Transaction<SchedulingTenantDb>,
  input: { readonly tenantId: string; readonly consumerId: string; readonly correlationId: string; readonly now: Date },
): Promise<number> {
  const rows = await trx
    .selectFrom('scheduling_series')
    .selectAll()
    .where('consumer_id', '=', uuidToBin(input.consumerId))
    .where('state', '<>', 'ended')
    .forUpdate()
    .execute();
  for (const series of rows) {
    await trx
      .updateTable('scheduling_series_occurrence')
      .set({ state: 'skipped', skip_reason: 'conflict_unresolved', conflict_alternatives: null, updated_at: input.now })
      .where('series_id', '=', series.series_id)
      .where('planned_start', '>', input.now)
      .where('state', 'in', ['in_conflict', 'planned'])
      .execute();
    await transitionIn(
      trx,
      series,
      { tenantId: input.tenantId, seriesId: binToUuid(series.series_id), actor: SYSTEM, correlationId: input.correlationId },
      { state: 'ended', from: ['active', 'paused', 'paused_for_no_shows', 'awaiting_payment'], kind: 'end', event: 'scheduling.series.ended.v1', now: input.now },
      { end_reason: 'consumer_deleted', paused_from: null, paused_until: null },
    );
  }
  return rows.length;
}

/**
 * Libera as vezes futuras até `before` (ou todas): cancela o agendamento pela 009 e marca a vez `skipped`
 * com o motivo. Passadas nunca mudam.
 */
async function releaseFuture(
  deps: MaterializerDeps,
  series: SeriesRow,
  input: LifecycleInput,
  opts: { readonly now: Date; readonly before?: Date; readonly reason: 'pause' | 'no_show_pause' },
): Promise<number> {
  const rows = await deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.sequence', 'o.planned_start', 'o.state', 'o.appointment_id', 'a.state as appointment_state'])
    .where('o.series_id', '=', series.series_id)
    .where('o.planned_start', '>', opts.now)
    .execute();
  let released = 0;
  for (const o of rows) {
    if (!countsAsFuture(o.state, o.appointment_state)) continue;
    if (opts.before && new Date(o.planned_start).getTime() >= opts.before.getTime()) continue;
    if (o.state === 'materialized' && o.appointment_id) {
      const actor = input.actor;
      await cancelAppointment(cancelDeps(deps), {
        appointmentId: binToUuid(o.appointment_id),
        actorType: actor.kind === 'system' ? 'staff' : actor.kind,
        actorId: actor.kind === 'consumer' ? actor.consumerId : actor.kind === 'staff' ? actor.caller.accountId : actorUuid('scheduling-series'),
        tenantId: input.tenantId,
        caller: actor.kind === 'staff' ? actor.caller : undefined,
        reason: LIFECYCLE_REASON,
        correlationId: input.correlationId,
      });
    }
    await deps.tenant.transaction().execute(async (trx) => {
      await trx
        .updateTable('scheduling_series_occurrence')
        .set({ state: 'skipped', skip_reason: opts.reason, conflict_alternatives: null, updated_at: opts.now })
        .where('series_id', '=', series.series_id)
        .where('sequence', '=', o.sequence)
        .execute();
      await publishOccurrenceEvent(
        trx,
        'scheduling.series_occurrence.skipped.v1',
        { seriesId: input.seriesId, sequence: o.sequence, appointmentId: o.appointment_id ? binToUuid(o.appointment_id) : null, plannedStart: new Date(o.planned_start), reason: opts.reason },
        { tenantId: input.tenantId, correlationId: input.correlationId, actor: seriesActorOf(input.actor) },
      );
    });
    released += 1;
    seriesOccurrencesTotal.add(1, { outcome: 'skipped', reason: opts.reason });
  }
  return released;
}

/**
 * Pausa até a data local `until` inclusive, no máximo 90 dias (spec 013, T028; REQ-SER-040). As vezes do
 * período ficam `skipped` (`pause`) e a série volta sozinha no dia seguinte (`seriesResumeJob`).
 */
export async function pauseSeries(deps: MaterializerDeps, input: LifecycleInput & { readonly until: string }): Promise<SeriesView> {
  const now = deps.now?.() ?? new Date();
  const series = await loadFor(deps, input);
  if (series.state !== 'active') throw new AppError('series.not_active', 409);
  const version = await currentVersion(deps.tenant, series.series_id);
  const today = utcToLocal(now, version.timezone).date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.until) || input.until < today) throw new AppError('series.pause_invalid', 422);
  const dayAfter = new Date(new Date(`${input.until}T00:00:00Z`).getTime() + DAY_MS).toISOString().slice(0, 10);
  const resumeAt = localToUtc(dayAfter, '00:00', version.timezone);
  if (resumeAt.getTime() - now.getTime() > MAX_PAUSE_DAYS * DAY_MS) throw new AppError('series.pause_too_long', 422, { vars: { days: MAX_PAUSE_DAYS } });

  await releaseFuture(deps, series, input, { now, before: resumeAt, reason: 'pause' });
  await transition(deps, series, input, { state: 'paused', from: ['active'], kind: 'pause', event: 'scheduling.series.paused.v1', now }, { paused_from: now, paused_until: resumeAt });
  return (await getSeriesView(deps.tenant, input.seriesId))!;
}

/**
 * Retoma a série pausada (pela pessoa ou no fim da pausa) ou pausada por faltas (zera a contagem) e
 * completa as 4 futuras (REQ-SER-040/043).
 */
export async function resumeSeries(deps: MaterializerDeps, input: LifecycleInput): Promise<SeriesView> {
  const now = deps.now?.() ?? new Date();
  const series = await loadFor(deps, input);
  if (series.state !== 'paused' && series.state !== 'paused_for_no_shows') throw new AppError('series.not_paused', 409);
  await transition(
    deps,
    series,
    input,
    { state: 'active', from: ['paused', 'paused_for_no_shows'], kind: 'resume', event: 'scheduling.series.resumed.v1', now },
    { paused_from: null, paused_until: null, consecutive_no_shows: 0 },
  );
  await materializeSeries(deps, { tenantId: input.tenantId, seriesId: input.seriesId, correlationId: input.correlationId });
  return (await getSeriesView(deps.tenant, input.seriesId))!;
}

const PRICE_NOTICE_END_REASON = 'Série encerrada sem custo após aviso de mudança de preço ou política';

/**
 * Vezes futuras da série encerrada sem custo (T040; D59): o agendamento é cancelado pelo estabelecimento
 * (sem multa ao consumidor, 009/010); a vez em conflito ou planejada sai da série, como no cancelamento.
 */
async function cancelFutureWithoutFees(deps: MaterializerDeps, series: SeriesRow, input: LifecycleInput, now: Date): Promise<void> {
  const rows = await deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.sequence', 'o.state', 'o.appointment_id', 'a.state as appointment_state'])
    .where('o.series_id', '=', series.series_id)
    .where('o.planned_start', '>', now)
    .execute();
  for (const o of rows) {
    if (!countsAsFuture(o.state, o.appointment_state)) continue;
    if (o.state === 'materialized' && o.appointment_id) {
      await cancelAppointment(cancelDeps(deps), {
        appointmentId: binToUuid(o.appointment_id),
        actorType: 'staff',
        actorId: actorUuid('scheduling-series'),
        tenantId: input.tenantId,
        caller: undefined,
        reason: PRICE_NOTICE_END_REASON,
        correlationId: input.correlationId,
      });
      continue;
    }
    await deps.tenant
      .updateTable('scheduling_series_occurrence')
      .set({ state: 'skipped', skip_reason: 'conflict_unresolved', conflict_alternatives: null, updated_at: now })
      .where('series_id', '=', series.series_id)
      .where('sequence', '=', o.sequence)
      .where('state', 'in', ['in_conflict', 'planned'])
      .execute();
  }
}

/**
 * Encerra a série (REQ-SER-041): cancela as futuras pelo mesmo caminho de "a série inteira" (multas com
 * ciência do consumidor) e, sem futuras, só muda o estado. `reason` vem do sistema (`finished`,
 * `professional_left`, `consumer_deleted`); pela pessoa é `manual`.
 */
export async function endSeries(
  deps: MaterializerDeps,
  input: LifecycleInput & {
    readonly reason?: SeriesEndReason | undefined;
    readonly feesAck?: boolean | undefined;
    /** "Encerrar sem custo" depois do aviso de mudança de preço ou política (T040; DF D59). */
    readonly withoutFees?: boolean | undefined;
  },
): Promise<SeriesView> {
  const now = deps.now?.() ?? new Date();
  const series = await loadFor(deps, input);
  if (series.state === 'ended') throw new AppError('series.not_active', 409);
  const reason = input.reason ?? 'manual';

  if (input.withoutFees) {
    // Só até a primeira vez com os termos novos; as vezes já criadas saem pelo estabelecimento, sem multa.
    if (!canEndWithoutFees(series)) throw new AppError('series.no_price_notice', 409);
    await cancelFutureWithoutFees(deps, series, input, now);
    await transition(
      deps,
      series,
      input,
      { state: 'ended', from: ['active', 'paused', 'paused_for_no_shows', 'awaiting_payment'], kind: 'end', event: 'scheduling.series.ended.v1', now },
      { end_reason: reason, paused_from: null, paused_until: null },
    );
    return (await getSeriesView(deps.tenant, input.seriesId))!;
  }

  if (input.actor.kind !== 'system') {
    const next = await deps.tenant
      .selectFrom('scheduling_series_occurrence as o')
      .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
      .select(['o.sequence', 'o.state', 'a.state as appointment_state'])
      .where('o.series_id', '=', series.series_id)
      .where('o.planned_start', '>', now)
      .orderBy('o.sequence')
      .execute();
    const first = next.find((o) => o.state !== 'skipped' && countsAsFuture(o.state, o.appointment_state));
    if (first) {
      return changeOccurrences(deps, {
        tenantId: input.tenantId,
        seriesId: input.seriesId,
        sequence: first.sequence,
        action: 'cancel',
        scope: 'whole_series',
        feesAck: input.feesAck,
        actor: input.actor,
        correlationId: input.correlationId,
      });
    }
  }
  await transition(
    deps,
    series,
    input,
    { state: 'ended', from: ['active', 'paused', 'paused_for_no_shows', 'awaiting_payment'], kind: 'end', event: 'scheduling.series.ended.v1', now },
    { end_reason: reason, paused_from: null, paused_until: null },
  );
  return (await getSeriesView(deps.tenant, input.seriesId))!;
}

/**
 * Passa a série a outro profissional a partir de uma vez (REQ-SER-042): nova versão da regra com o
 * profissional e nova reserva de cada futura no mesmo horário; a que não couber fica em conflito.
 */
export async function transferProfessional(
  deps: MaterializerDeps,
  input: LifecycleInput & { readonly actor: OccurrenceActor; readonly professionalId: string; readonly fromSequence: number },
): Promise<SeriesView> {
  if (input.actor.kind !== 'staff') throw new AppError('authz.forbidden', 403);
  const series = await loadFor(deps, input);
  const occ = await deps.tenant
    .selectFrom('scheduling_series_occurrence')
    .select('planned_start')
    .where('series_id', '=', series.series_id)
    .where('sequence', '=', input.fromSequence)
    .executeTakeFirst();
  if (!occ) throw new AppError('series.occurrence_not_found', 404);
  return changeOccurrences(deps, {
    tenantId: input.tenantId,
    seriesId: input.seriesId,
    sequence: input.fromSequence,
    action: 'reschedule',
    scope: 'this_and_following',
    start: new Date(occ.planned_start).toISOString(),
    professionalId: input.professionalId,
    keepOwnTime: false,
    transfer: true,
    actor: input.actor,
    correlationId: input.correlationId,
  });
}

/**
 * Fim da pausa e fim natural (spec 013, T028; REQ-SER-040/041), de hora em hora no `workers`: retoma as
 * pausadas cujo `paused_until` passou e encerra (`finished`) as ativas sem próxima vez e sem futuras.
 */
export async function runLifecycleTick(deps: MaterializerDeps, input: { readonly tenantId: string }): Promise<{ resumed: number; finished: number }> {
  const now = deps.now?.() ?? new Date();
  let resumed = 0;
  let finished = 0;
  const due = await deps.tenant.selectFrom('scheduling_series').select('series_id').where('state', '=', 'paused').where('paused_until', '<=', now).limit(500).execute();
  for (const s of due) {
    const seriesId = binToUuid(s.series_id);
    await resumeSeries(deps, { tenantId: input.tenantId, seriesId, actor: { kind: 'system' }, correlationId: requestUuid(`series-resume:${seriesId}:${now.toISOString().slice(0, 10)}`) });
    resumed += 1;
  }

  const active = await deps.tenant.selectFrom('scheduling_series').select('series_id').where('state', '=', 'active').limit(2000).execute();
  for (const s of active) {
    if (!(await hasNothingAhead(deps.tenant, s.series_id, now))) continue;
    const seriesId = binToUuid(s.series_id);
    const r = await materializeSeries(deps, { tenantId: input.tenantId, seriesId, correlationId: requestUuid(`series-finish:${seriesId}`) });
    if (r.materialized + r.inConflict > 0) continue;
    if (!(await hasNothingAhead(deps.tenant, s.series_id, now))) continue;
    const series = await deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', s.series_id).executeTakeFirstOrThrow();
    const ok = await transition(
      deps,
      series,
      { tenantId: input.tenantId, seriesId, actor: { kind: 'system' }, correlationId: requestUuid(`series-finish:${seriesId}`) },
      { state: 'ended', from: ['active'], kind: 'end', event: 'scheduling.series.ended.v1', now },
      { end_reason: 'finished' },
    );
    if (ok) finished += 1;
  }
  return { resumed, finished };
}

async function hasNothingAhead(tenant: Kysely<SchedulingTenantDb>, seriesBin: Buffer, now: Date): Promise<boolean> {
  const rows = await tenant
    .selectFrom('scheduling_series_occurrence as o')
    .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.state', 'a.state as appointment_state'])
    .where('o.series_id', '=', seriesBin)
    .where('o.planned_start', '>', now)
    .execute();
  return !rows.some((o) => o.state !== 'skipped' && countsAsFuture(o.state, o.appointment_state));
}

/** Limite padrão de faltas seguidas antes de pausar (REQ-SER-043; `scheduling_series_settings`). */
export const DEFAULT_NO_SHOW_PAUSE_THRESHOLD = 2;

/**
 * Faltas seguidas (spec 013, T029; REQ-SER-043): recontadas a partir das vezes passadas, da mais recente
 * para trás, até a primeira concluída; vezes puladas ou canceladas não contam nem zeram. Recontar torna o
 * consumidor idempotente. Ao chegar ao limite da empresa (1 a 5, padrão 2), a série vai para
 * `paused_for_no_shows` e as futuras são liberadas.
 */
export async function recountNoShows(deps: MaterializerDeps, input: { readonly tenantId: string; readonly seriesId: string; readonly correlationId: string }): Promise<{ consecutive: number; paused: boolean }> {
  const now = deps.now?.() ?? new Date();
  const seriesBin = uuidToBin(input.seriesId);
  const series = await deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', seriesBin).executeTakeFirst();
  if (!series) return { consecutive: 0, paused: false };
  const rows = await deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .innerJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.sequence', 'a.state as appointment_state'])
    .where('o.series_id', '=', seriesBin)
    .where('a.state', 'in', ['NO_SHOW', 'CONCLUIDO'])
    .orderBy('o.sequence', 'desc')
    .execute();
  let consecutive = 0;
  for (const r of rows) {
    if (r.appointment_state !== 'NO_SHOW') break;
    consecutive += 1;
  }
  await deps.tenant.updateTable('scheduling_series').set({ consecutive_no_shows: consecutive }).where('series_id', '=', seriesBin).execute();
  if (series.state !== 'active') return { consecutive, paused: false };

  const settings = await deps.tenant.selectFrom('scheduling_series_settings').select('no_show_pause_threshold').where('business_id', '=', series.business_id).executeTakeFirst();
  const threshold = settings?.no_show_pause_threshold ?? DEFAULT_NO_SHOW_PAUSE_THRESHOLD;
  if (consecutive < threshold) return { consecutive, paused: false };

  const ctx: LifecycleInput = { tenantId: input.tenantId, seriesId: input.seriesId, actor: { kind: 'system' }, correlationId: input.correlationId };
  const paused = await transition(deps, series, ctx, { state: 'paused_for_no_shows', from: ['active'], kind: 'pause_for_no_shows', event: 'scheduling.series.paused_for_no_shows.v1', now });
  if (paused) await releaseFuture(deps, series, ctx, { now, reason: 'no_show_pause' });
  return { consecutive, paused };
}

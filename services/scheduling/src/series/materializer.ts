import { eventTypeForTransition, type AppointmentState } from '@koovela/domain-appointment-state';
import { expand } from '@koovela/domain-recurrence';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Redis } from 'ioredis';
import type { Kysely, Transaction } from 'kysely';
import { freezeAppointmentVersions } from '../appointments/freeze.ts';
import { packageSessionFrozen } from '../appointments/package-sessions.ts';
import { eventPayloadFromRow, type AppointmentRow } from '../appointments/transition.ts';
import { resolveDisplayMeta } from '../appointments/view.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { actorUuid, enqueueSchedulingEvent, requestUuid } from '../events.ts';
import { seriesOccurrencesTotal } from '../metrics.ts';
import { createOccupancy } from '../occupancy/write.ts';
import { upsertConsumerAppointmentIndex } from '../projections/consumer-index.ts';
import { alternativesOf, isConflict, markConflict, recordConflict, type StoredAlternative } from './conflicts.ts';
import { publishOccurrenceEvent, type SeriesEventContext } from './events.ts';
import { markNoticeApplied, priceNoticeGate } from './price-change-notice.ts';
import { depositDueCents, isPackageUnavailable, packageTargetOf, reserveSession, returnSession, type HeldSession } from './payment.ts';
import { ruleOf, versionFor, type RuleVersionRow } from './rule.ts';
import { awaitPayment } from './state.ts';

/** Sempre 4 ocorrências futuras materializadas para série ativa (PEN-12; REQ-SER-010). */
export const FUTURE_OCCURRENCES = 4;

export interface MaterializerDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly projections: Kysely<SchedulingProjectionsDb>;
  readonly ports: SchedulingPorts;
  readonly getRedis: () => Promise<Redis | null>;
  readonly cache?: FreeTimeCache | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface MaterializeResult {
  readonly materialized: number;
  readonly inConflict: number;
  readonly skippedReason?: 'not_active' | 'tenant_inactive' | 'not_found' | undefined;
}

type SeriesRow = SchedulingTenantDb['scheduling_series'];

/**
 * Materializador idempotente (spec 013, T008; research R3):
 * - completa a série até haver 4 ocorrências futuras (materializadas ou em conflito), mesmo além do
 *   horizonte de agendamento do negócio;
 * - cada ocorrência vira um agendamento da 009 (`origin = series`) protegido pela ocupação da 008,
 *   na mesma transação da linha da ocorrência; combo reserva todas as etapas ou nenhuma;
 * - a PK `(series_id, sequence)` impede duplicata quando duas execuções correm juntas;
 * - horário ocupado ou fora do expediente → ocorrência `in_conflict` com até 3 alternativas;
 * - congela as versões vigentes no momento da materialização (REQ-SER-011/013);
 * - série com pacote reserva uma sessão por ocorrência; sem sessão, a série passa a `awaiting_payment`
 *   e nenhuma ocorrência é criada (REQ-SER-004/044);
 * - série com sinal por ocorrência cria a vez em `PENDENTE_PAGAMENTO`, e o `workers` cobra o cartão depois
 *   (T043); a que venceu sem pagamento guarda o lugar dela até a pessoa trocar a forma de pagamento;
 * - série fora de `active` ou tenant fora do estado ativo não recebe ocorrências novas. Consumidor
 *   desativado encerra a série (`consumer_deleted`, T029), e série encerrada não materializa.
 */
export async function materializeSeries(
  deps: MaterializerDeps,
  input: { readonly tenantId: string; readonly seriesId: string; readonly correlationId: string; readonly held?: HeldSession | undefined },
): Promise<MaterializeResult> {
  const now = deps.now?.() ?? new Date();
  const seriesBin = uuidToBin(input.seriesId);
  const series = await deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', seriesBin).executeTakeFirst();
  if (!series) return { materialized: 0, inConflict: 0, skippedReason: 'not_found' };
  if (series.state !== 'active') return { materialized: 0, inConflict: 0, skippedReason: 'not_active' };

  const tenantState = await deps.ports.tenancy.getTenantState({ tenantId: input.tenantId });
  if (tenantState !== null && tenantState !== 'active') {
    return { materialized: 0, inConflict: 0, skippedReason: 'tenant_inactive' };
  }

  const versions = (await deps.tenant
    .selectFrom('scheduling_series_rule_version')
    .selectAll()
    .where('series_id', '=', seriesBin)
    .execute()) as RuleVersionRow[];
  if (versions.length === 0) return { materialized: 0, inConflict: 0, skippedReason: 'not_found' };

  const existing = await deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.sequence', 'o.planned_start', 'o.state', 'o.has_own_time', 'o.updated_at', 'a.state as appointment_state'])
    .where('o.series_id', '=', seriesBin)
    .execute();
  let future = existing.filter((o) => holdsFutureSpot(o.state, o.appointment_state) && new Date(o.planned_start).getTime() > now.getTime()).length;
  let nextSeq = existing.reduce((m, o) => Math.max(m, o.sequence), 0) + 1;

  let materialized = 0;
  let inConflict = 0;
  const overdue = existing.filter((o) => o.state === 'materialized' && o.appointment_state === 'EXPIRADO' && new Date(o.planned_start).getTime() > now.getTime());
  for (const o of overdue.length > 0 ? await payableAgain(deps, seriesBin, overdue) : []) {
    const version = versionFor(versions, o.sequence);
    if (!version) continue;
    const [occ] = o.has_own_time ? [] : expand(ruleOf(version), o.sequence, 1);
    const start = occ?.startUtc ?? new Date(o.planned_start);
    if (start.getTime() <= now.getTime()) continue;
    const gate = await priceNoticeGate(deps, { tenantId: input.tenantId, series, version, start, now, correlationId: input.correlationId });
    if (!gate.allowed) break;
    const outcome = await materializeOne(deps, { tenantId: input.tenantId, series, version, sequence: o.sequence, plannedStart: start, correlationId: input.correlationId, now, held: input.held, reopen: { hasOwnTime: Boolean(o.has_own_time) } });
    if (outcome === 'not_active') return { materialized, inConflict, skippedReason: 'not_active' };
    if (outcome === 'unpaid') {
      await awaitPayment(deps.tenant, series, { tenantId: input.tenantId, correlationId: input.correlationId, now });
      return { materialized, inConflict };
    }
    if (gate.appliesNotice && outcome === 'materialized') await markNoticeApplied(deps, series, now);
    if (outcome === 'materialized') materialized += 1;
    if (outcome === 'in_conflict') inConflict += 1;
    if (outcome === 'materialized' || outcome === 'in_conflict') seriesOccurrencesTotal.add(1, { outcome });
  }
  for (let guard = 0; future < FUTURE_OCCURRENCES && guard < 200; guard += 1) {
    const version = versionFor(versions, nextSeq);
    if (!version) break;
    const [occ] = expand(ruleOf(version), nextSeq, 1);
    if (!occ) break; // fim da série
    const sequence = nextSeq;
    nextSeq += 1;
    if (occ.startUtc.getTime() <= now.getTime()) continue; // passado (ex.: série retomada): não materializa

    // Preço ou política mudou: avisa antes e só cria a vez 48 h depois do aviso (T040; D59).
    const gate = await priceNoticeGate(deps, { tenantId: input.tenantId, series, version, start: occ.startUtc, now, correlationId: input.correlationId });
    if (!gate.allowed) break;

    const outcome = await materializeOne(deps, { tenantId: input.tenantId, series, version, sequence, plannedStart: occ.startUtc, correlationId: input.correlationId, now, held: input.held });
    if (outcome === 'not_active') break;
    if (outcome === 'unpaid') {
      await awaitPayment(deps.tenant, series, { tenantId: input.tenantId, correlationId: input.correlationId, now });
      break;
    }
    if (gate.appliesNotice && outcome === 'materialized') await markNoticeApplied(deps, series, now);
    if (outcome === 'materialized') materialized += 1;
    if (outcome === 'in_conflict') inConflict += 1;
    if (outcome === 'materialized' || outcome === 'in_conflict') seriesOccurrencesTotal.add(1, { outcome });
    if (outcome !== 'skipped') future += 1;
  }
  return { materialized, inConflict };
}

/**
 * Ocorrência que ocupa uma das 4 vagas futuras: em conflito, planejada ou com agendamento ainda ativo.
 * Agendamento cancelado (pelo consumidor ou pelo estabelecimento) libera a vaga, e a série continua
 * (spec 013, US3 e edge case "desmarcada pelo estabelecimento").
 */
export function countsAsFuture(state: string, appointmentState: string | null | undefined): boolean {
  if (state === 'skipped') return false;
  if (state !== 'materialized') return true;
  return !(appointmentState && RELEASED_STATES.has(appointmentState));
}

/**
 * Uma das 4 vagas futuras do materializador. A vez que venceu sem o sinal pago continua contando: sem isso, um
 * cartão recusado faria a série criar e tentar cobrar vezes novas todo dia, cada vez mais à frente.
 */
export const holdsFutureSpot = (state: string, appointmentState: string | null | undefined): boolean =>
  countsAsFuture(state, appointmentState) || (state === 'materialized' && appointmentState === 'EXPIRADO');

/** Vezes vencidas sem pagamento cuja forma de pagamento foi trocada depois da cobrança: podem ser criadas de novo. */
async function payableAgain<T extends { readonly updated_at: Date }>(deps: MaterializerDeps, seriesBin: Buffer, overdue: readonly T[]): Promise<T[]> {
  const changed = await deps.tenant
    .selectFrom('scheduling_series_change')
    .select('at')
    .where('series_id', '=', seriesBin)
    .where('kind', '=', 'change_payment')
    .orderBy('at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return changed ? overdue.filter((o) => new Date(o.updated_at).getTime() < new Date(changed.at).getTime()) : [];
}

const RELEASED_STATES = new Set(['CANCELADO_USUARIO', 'CANCELADO_ESTABELECIMENTO', 'REAGENDADO', 'EXPIRADO']);

type Outcome = 'materialized' | 'in_conflict' | 'duplicate' | 'skipped' | 'not_active' | 'unpaid';

async function materializeOne(
  deps: MaterializerDeps,
  input: {
    readonly tenantId: string;
    readonly series: SeriesRow;
    readonly version: RuleVersionRow;
    readonly sequence: number;
    readonly plannedStart: Date;
    readonly correlationId: string;
    readonly now: Date;
    readonly held?: HeldSession | undefined;
    /** Vez que já existe e venceu sem pagamento: reserva de novo a mesma sequência. */
    readonly reopen?: { readonly hasOwnTime: boolean } | undefined;
  },
): Promise<Outcome> {
  const { series, version, sequence, plannedStart, now } = input;
  const seriesId = binToUuid(series.series_id);
  const consumerId = binToUuid(series.consumer_id);
  const professionalId = version.professional_id ? binToUuid(version.professional_id) : null;

  let alternatives: readonly StoredAlternative[] = [];
  try {
    const done = await deps.tenant.transaction().execute(async (trx) => {
      // Quem encerra ou pausa a série espera esta vez terminar; se já mudou, nada é criado.
      const live = await trx.selectFrom('scheduling_series').select(['state', 'payment_mode', 'package_account_id']).where('series_id', '=', series.series_id).forShare().executeTakeFirst();
      if (live?.state !== 'active') return 'not_active' as const;
      const claimed = input.reopen ? await claimOverdue(trx, series.series_id, sequence, plannedStart, version) : await claimNew(trx, series.series_id, sequence, plannedStart, version, now);
      if (!claimed) return null;

      return bookOccurrence(deps, trx, {
        tenantId: input.tenantId,
        series: { ...series, ...live },
        version,
        sequence,
        start: plannedStart,
        professionalId,
        correlationId: input.correlationId,
        now,
        held: input.held,
        hasOwnTime: input.reopen?.hasOwnTime,
      });
    });

    if (done === 'not_active') return done;
    if (!done) return 'duplicate';
    await projectAppointment(deps, input.tenantId, consumerId, done.row, done.appointmentId, done.professionalName).catch(() => undefined);
    return 'materialized';
  } catch (err) {
    if (isPackageUnavailable(err)) return 'unpaid';
    if (!isConflict(err)) throw err;
    alternatives = alternativesOf(err);
  }

  if (input.reopen) {
    return deps.tenant.transaction().execute(async (trx) => {
      if (!(await claimOverdue(trx, series.series_id, sequence, plannedStart, version))) return 'duplicate' as const;
      await markConflict(trx, { seriesBin: series.series_id, sequence, ruleVersionId: version.rule_version_id, start: plannedStart, alternatives, now });
      await publishOccurrenceEvent(
        trx,
        'scheduling.series_occurrence.in_conflict.v1',
        { seriesId, sequence, appointmentId: null, plannedStart, reason: 'slot_unavailable' },
        { tenantId: input.tenantId, correlationId: input.correlationId, actor: { kind: 'system' } },
      );
      return 'in_conflict' as const;
    });
  }
  const recorded = await recordConflict(deps.tenant, {
    tenantId: input.tenantId,
    seriesId,
    seriesBin: series.series_id,
    ruleVersionId: version.rule_version_id,
    sequence,
    plannedStart,
    alternatives,
    correlationId: input.correlationId,
    now,
  });
  return recorded ? 'in_conflict' : 'duplicate';
}

/** Cria a linha da vez; `false` se outra execução já a criou (PK `(series_id, sequence)`). */
async function claimNew(trx: Transaction<SchedulingTenantDb>, seriesBin: Buffer, sequence: number, start: Date, version: RuleVersionRow, now: Date): Promise<boolean> {
  const ins = await trx
    .insertInto('scheduling_series_occurrence')
    .values({
      series_id: seriesBin,
      sequence,
      rule_version_id: version.rule_version_id,
      planned_start: start,
      state: 'planned',
      appointment_id: null,
      has_own_time: false,
      conflict_alternatives: null,
      conflict_deadline: null,
      skip_reason: null,
      updated_at: now,
    })
    .ignore()
    .executeTakeFirst();
  return Number(ins.numInsertedOrUpdatedRows ?? 0n) > 0;
}

/** Trava a vez vencida sem pagamento; `false` se outra execução já a reservou de novo. */
async function claimOverdue(trx: Transaction<SchedulingTenantDb>, seriesBin: Buffer, sequence: number, start: Date, version: RuleVersionRow): Promise<boolean> {
  const row = await trx
    .selectFrom('scheduling_series_occurrence as o')
    .innerJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select('a.state')
    .where('o.series_id', '=', seriesBin)
    .where('o.sequence', '=', sequence)
    .forUpdate()
    .executeTakeFirst();
  if (row?.state !== 'EXPIRADO') return false;
  await trx
    .updateTable('scheduling_series_occurrence')
    .set({ planned_start: start, rule_version_id: version.rule_version_id })
    .where('series_id', '=', seriesBin)
    .where('sequence', '=', sequence)
    .execute();
  return true;
}

export interface BookOccurrenceInput {
  readonly tenantId: string;
  readonly series: SeriesRow;
  readonly version: RuleVersionRow;
  readonly sequence: number;
  readonly start: Date;
  readonly professionalId: string | null;
  readonly correlationId: string;
  readonly now: Date;
  /** Horário escolhido fora da regra (alternativa ou "só esta"): preservado em mudanças maiores (REQ-SER-033). */
  readonly hasOwnTime?: boolean | undefined;
  readonly eventType?: 'scheduling.series_occurrence.materialized.v1' | 'scheduling.series_occurrence.alternative_chosen.v1' | undefined;
  readonly actor?: SeriesEventContext['actor'] | undefined;
  /** Sessão de pacote já reservada por quem chamou (criação ou troca de pagamento). */
  readonly held?: HeldSession | undefined;
}

export interface BookedOccurrence {
  readonly row: AppointmentRow;
  readonly appointmentId: string;
  readonly professionalName: string | undefined;
}

/**
 * Reserva a ocorrência na transação do chamador: ocupação protegida da 008 (combo: todas as etapas ou
 * nenhuma), agendamento da 009 com `origin = series`, transição, ocorrência `materialized` e eventos. Nasce
 * CONFIRMADO ou, com sinal exigido, PENDENTE_PAGAMENTO com a cobrança a fazer. Série com pacote reserva a
 * sessão na 012 e a guarda em `frozen`; se a gravação falhar, a sessão volta ao pacote. Lança o conflito da 008 (`SlotTakenError`) ou a recusa do pacote sem gravar nada.
 */
export async function bookOccurrence(deps: MaterializerDeps, trx: Transaction<SchedulingTenantDb>, input: BookOccurrenceInput): Promise<BookedOccurrence> {
  const { series, version } = input;
  const consumerId = binToUuid(series.consumer_id);
  const branchId = binToUuid(series.branch_id);
  const businessId = binToUuid(series.business_id);
  const itemId = binToUuid(version.item_id);
  const professionalId = input.professionalId;
  const appointmentId = newId();
  const occ = await createOccupancy(
    { tenant: deps.tenant, trx, projections: deps.projections, ports: deps.ports, getRedis: deps.getRedis, cache: deps.cache, now: deps.now },
    {
      tenantId: input.tenantId,
      branch_id: branchId,
      item_kind: version.item_kind,
      item_id: itemId,
      professional_id: professionalId,
      start: input.start.toISOString(),
      origin: 'series',
      consumer_id: consumerId,
      kind: 'definitive',
      appointment_id: appointmentId,
      correlationId: input.correlationId,
    },
  );

  const frozen = await freezeAppointmentVersions(deps.ports, {
    tenantId: input.tenantId,
    businessId,
    branchId,
    itemKind: version.item_kind,
    itemId,
    professionalId: occ.professional_id,
    at: input.start,
    requirePublicVisibility: false,
  });

  const target = packageTargetOf(input.tenantId, series, version);
  if (!target) {
    const deposit = await depositDueCents(deps.ports, input.tenantId, series, version, input.start, frozen.priceSnapshotCents);
    // Congelado como no `confirm` da 009: é o valor que a 012 cobra.
    const versions = deposit === null ? frozen : { ...frozen, frozen: { ...frozen.frozen, deposit_due_cents: deposit.toString() } };
    return writeOccurrence(trx, input, { appointmentId, occ, versions, depositDue: deposit !== null });
  }
  const held = input.held?.ref ?? null;
  const session = held ?? (await reserveSession(deps.ports, target, appointmentId));
  try {
    const booked = await writeOccurrence(trx, input, {
      appointmentId,
      occ,
      versions: { ...frozen, frozen: { ...frozen.frozen, ...packageSessionFrozen(session.accountId, session.reservationId) } },
    });
    if (held && input.held) input.held.ref = null;
    return booked;
  } catch (err) {
    if (!held) await returnSession(deps.ports, target, session);
    throw err;
  }
}

/** Grava o agendamento, as etapas, a transição, a ocorrência e os eventos na transação do chamador. */
async function writeOccurrence(
  trx: Transaction<SchedulingTenantDb>,
  input: BookOccurrenceInput,
  booking: {
    readonly appointmentId: string;
    readonly occ: Awaited<ReturnType<typeof createOccupancy>>;
    readonly versions: Awaited<ReturnType<typeof freezeAppointmentVersions>>;
    readonly depositDue?: boolean | undefined;
  },
): Promise<BookedOccurrence> {
  const { series, version, sequence, professionalId, now } = input;
  const { appointmentId, occ, versions: frozen } = booking;
  const state: AppointmentState = booking.depositDue ? 'PENDENTE_PAGAMENTO' : 'CONFIRMADO';
  const seriesId = binToUuid(series.series_id);
  const itemId = binToUuid(version.item_id);
  const apptBin = uuidToBin(appointmentId);
  const ctx: SeriesEventContext = { tenantId: input.tenantId, correlationId: input.correlationId, actor: input.actor ?? { kind: 'system' } };

  await trx
    .insertInto('scheduling_appointment')
    .values({
      appointment_id: apptBin,
      business_id: series.business_id,
      branch_id: series.branch_id,
      consumer_id: series.consumer_id,
      subject_id: null,
      professional_id: uuidToBin(occ.professional_id),
      item_kind: version.item_kind,
      item_id: version.item_id,
      start_at: new Date(occ.shown_start),
      end_at: new Date(occ.shown_end),
      timezone: version.timezone,
      state,
      origin_ref: `series:${seriesId}:${sequence}`,
      origin: 'series',
      channel: series.created_by_kind === 'staff' ? 'staff_panel' : 'consumer_app',
      consumer_chose_professional: Boolean(professionalId),
      note: null,
      occupancy_id: uuidToBin(occ.occupancy_id),
      rescheduled_from_id: null,
      price_snapshot_cents: frozen.priceSnapshotCents,
      currency: 'BRL',
      gift_card_applied_cents: 0n,
      gift_card_id: null,
      campaign_discount_cents: 0n,
      campaign_id: null,
      loyalty_discount_cents: 0n,
      loyalty_redemption_id: null,
      final_amount_cents: null,
      frozen: JSON.stringify(frozen.frozen),
      checked_in_at: null,
      checked_out_at: null,
      recorded_offline: false,
      created_by: series.created_by,
      created_at: now,
      updated_at: now,
    })
    .execute();

  const steps = occ.steps?.length
    ? occ.steps
    : [{ step_index: 1, occupancy_id: occ.occupancy_id, shown_start: occ.shown_start, shown_end: occ.shown_end }];
  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i]!;
    const sv = frozen.stepVersions[i];
    await trx
      .insertInto('scheduling_appointment_step')
      .values({
        appointment_id: apptBin,
        step_index: s.step_index,
        service_id: uuidToBin(sv?.service_id ?? itemId),
        service_version_id: uuidToBin(sv?.service_version_id ?? frozen.frozen.service_version_id ?? itemId),
        start_at: new Date(s.shown_start),
        end_at: new Date(s.shown_end),
        occupancy_id: uuidToBin(s.occupancy_id),
        checked_in_at: null,
        checked_out_at: null,
      })
      .execute();
  }

  const row = (await trx.selectFrom('scheduling_appointment').selectAll().where('appointment_id', '=', apptBin).executeTakeFirstOrThrow()) as AppointmentRow;
  await trx
    .insertInto('scheduling_appointment_transition')
    .values({
      transition_id: uuidToBin(newId()),
      appointment_id: apptBin,
      from_state: null,
      to_state: state,
      actor_type: 'system',
      actor_id: uuidToBin(actorUuid('scheduling-series')),
      origin: 'series',
      reason: null,
      occurred_at: now,
      correlation_id: uuidToBin(requestUuid(input.correlationId)),
    })
    .execute();

  await trx
    .updateTable('scheduling_series_occurrence')
    .set({ state: 'materialized', appointment_id: apptBin, has_own_time: input.hasOwnTime ?? false, conflict_alternatives: null, conflict_deadline: null, deposit_charge: booking.depositDue ? 'pending' : null, updated_at: now })
    .where('series_id', '=', series.series_id)
    .where('sequence', '=', sequence)
    .execute();

  await enqueueSchedulingEvent(trx, eventTypeForTransition(null, state), eventPayloadFromRow(row, null, state, null), {
    tenantId: input.tenantId,
    actorType: 'system',
    actorId: 'scheduling-series',
    correlationId: input.correlationId,
  });
  await publishOccurrenceEvent(trx, input.eventType ?? 'scheduling.series_occurrence.materialized.v1', { seriesId, sequence, appointmentId, plannedStart: input.start }, ctx);
  return { row, appointmentId, professionalName: frozen.professionalDisplayName };
}

export async function projectAppointment(
  deps: MaterializerDeps,
  tenantId: string,
  consumerId: string,
  row: AppointmentRow,
  appointmentId: string,
  professionalName: string | undefined,
): Promise<void> {
  const meta = await resolveDisplayMeta({ ports: deps.ports, projections: deps.projections }, { tenantId, row, professionalNameHint: professionalName || undefined });
  await upsertConsumerAppointmentIndex(deps.projections, {
    consumer_id: consumerId,
    tenant_id: tenantId,
    appointment_id: appointmentId,
    item_kind: row.item_kind,
    item_id: binToUuid(row.item_id),
    business_name: meta.businessName,
    business_slug: meta.businessSlug,
    branch_id: binToUuid(row.branch_id),
    branch_name: meta.branchName,
    service_name: meta.serviceName,
    professional_id: binToUuid(row.professional_id),
    professional_display_name: meta.professionalDisplayName,
    start_at: new Date(row.start_at),
    end_at: new Date(row.end_at),
    timezone: row.timezone,
    state: row.state,
    establishment_unavailable: false,
  });
}

/** Séries ativas com menos de 4 futuras: alvo do job diário do `workers` (T008). */
export async function listSeriesNeedingMaterialization(tenant: Kysely<SchedulingTenantDb>, now: Date): Promise<string[]> {
  const rows = await tenant
    .selectFrom('scheduling_series as s')
    .leftJoin('scheduling_series_occurrence as o', (j) =>
      j.onRef('o.series_id', '=', 's.series_id').on('o.planned_start', '>', now).on('o.state', '<>', 'skipped'),
    )
    .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['s.series_id', 'o.state', 'a.state as appointment_state'])
    .where('s.state', '=', 'active')
    .execute();
  const future = new Map<string, number>();
  for (const r of rows) {
    const id = binToUuid(r.series_id);
    future.set(id, (future.get(id) ?? 0) + (r.state && countsAsFuture(r.state, r.appointment_state) ? 1 : 0));
  }
  return [...future].filter(([, n]) => n < FUTURE_OCCURRENCES).map(([id]) => id);
}

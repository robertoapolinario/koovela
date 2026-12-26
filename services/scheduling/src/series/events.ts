import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import type { SchedulingTenantDb, SeriesChangeKind, SeriesScope } from '../db.ts';
import { DOMAIN, SCHEDULING_EXCHANGE } from '../domain.ts';
import { actorUuid } from '../events.ts';

/**
 * Outbox e registro de mudanças das séries (spec 013, T009; REQ-SER-034; contrato
 * `series-events.asyncapi.yaml`). Toda mudança grava uma linha append-only em
 * `scheduling_series_change` e publica o evento na mesma transação.
 */
export type SeriesEventType =
  | 'scheduling.series.created.v1'
  | 'scheduling.series.rule_changed.v1'
  | 'scheduling.series.paused.v1'
  | 'scheduling.series.resumed.v1'
  | 'scheduling.series.paused_for_no_shows.v1'
  | 'scheduling.series.awaiting_payment.v1'
  | 'scheduling.series.ended.v1'
  | 'scheduling.series.professional_transferred.v1';

export type OccurrenceEventType =
  | 'scheduling.series_occurrence.materialized.v1'
  | 'scheduling.series_occurrence.in_conflict.v1'
  | 'scheduling.series_occurrence.skipped.v1'
  | 'scheduling.series_occurrence.alternative_chosen.v1'
  | 'scheduling.series_occurrence.deposit_declined.v1';

export interface SeriesActor {
  readonly kind: 'consumer' | 'staff' | 'system';
  /** Conta do ator; ausente para o sistema. */
  readonly accountId?: string | null | undefined;
}

type Db = Transaction<SchedulingTenantDb> | Kysely<SchedulingTenantDb>;

export interface SeriesEventContext {
  readonly tenantId: string;
  readonly correlationId: string;
  readonly actor: SeriesActor;
}

function envelopeActor(actor: SeriesActor): { type: 'user' | 'system'; id: string } {
  return actor.kind === 'system' || !actor.accountId
    ? { type: 'system', id: 'scheduling-series' }
    : { type: 'user', id: actor.accountId };
}

async function publish(trx: Db, eventType: string, data: Record<string, unknown>, ctx: SeriesEventContext): Promise<string> {
  const env = createEnvelope({
    event_type: eventType,
    tenant_id: ctx.tenantId,
    actor: envelopeActor(ctx.actor),
    correlation_id: ctx.correlationId,
    data,
  });
  await enqueue(trx as never, DOMAIN, SCHEDULING_EXCHANGE, env);
  return env.event_id;
}

export interface SeriesChangeInput {
  readonly seriesId: string;
  readonly kind: SeriesChangeKind;
  readonly scope?: SeriesScope | null | undefined;
  readonly fromSequence?: number | null | undefined;
  readonly previousRuleVersionId?: string | null | undefined;
  readonly newRuleVersionId?: string | null | undefined;
  readonly at: Date;
}

/** Grava a mudança (append-only) e devolve o id. */
export async function recordSeriesChange(trx: Db, actor: SeriesActor, input: SeriesChangeInput): Promise<string> {
  const changeId = newId();
  await trx
    .insertInto('scheduling_series_change')
    .values({
      change_id: uuidToBin(changeId),
      series_id: uuidToBin(input.seriesId),
      actor: actor.kind === 'system' || !actor.accountId ? null : uuidToBin(actorUuid(actor.accountId)),
      actor_kind: actor.kind,
      scope: input.scope ?? null,
      from_sequence: input.fromSequence ?? null,
      previous_rule_version_id: input.previousRuleVersionId ? uuidToBin(input.previousRuleVersionId) : null,
      new_rule_version_id: input.newRuleVersionId ? uuidToBin(input.newRuleVersionId) : null,
      kind: input.kind,
      at: input.at,
    })
    .execute();
  return changeId;
}

export interface SeriesEventData {
  readonly seriesId: string;
  readonly consumerId: string;
  readonly state: string;
  readonly scope?: SeriesScope | null | undefined;
  readonly ruleVersionId: string;
}

/** `scheduling.series.changed` (sem PII: só ids, estado e alcance). */
export async function publishSeriesEvent(trx: Db, eventType: SeriesEventType, data: SeriesEventData, ctx: SeriesEventContext): Promise<string> {
  return publish(
    trx,
    eventType,
    {
      series_id: data.seriesId,
      consumer_id: data.consumerId,
      kind: 'service',
      state: data.state,
      scope: data.scope ?? null,
      rule_version_id: data.ruleVersionId,
    },
    ctx,
  );
}

export interface OccurrenceEventData {
  readonly seriesId: string;
  readonly sequence: number;
  readonly appointmentId: string | null;
  readonly plannedStart: Date;
  readonly reason?: string | null | undefined;
}

/** `scheduling.series_occurrence.changed`. */
export async function publishOccurrenceEvent(trx: Db, eventType: OccurrenceEventType, data: OccurrenceEventData, ctx: SeriesEventContext): Promise<string> {
  return publish(
    trx,
    eventType,
    {
      series_id: data.seriesId,
      sequence: data.sequence,
      appointment_id: data.appointmentId,
      planned_start: data.plannedStart.toISOString(),
      reason: data.reason ?? null,
    },
    ctx,
  );
}

export interface PriceChangeNoticeData {
  readonly seriesId: string;
  readonly consumerId: string;
  readonly previousPriceCents: bigint;
  readonly newPriceCents: bigint;
  readonly policyChanged: boolean;
  readonly newTermsFrom: Date;
}

/** `scheduling.series.price_change_notice.v1` (T040; D59): sem PII, só ids, valores em centavos e datas. */
export async function publishPriceChangeNotice(trx: Db, data: PriceChangeNoticeData, ctx: SeriesEventContext): Promise<string> {
  return publish(
    trx,
    'scheduling.series.price_change_notice.v1',
    {
      series_id: data.seriesId,
      consumer_id: data.consumerId,
      previous_price_cents: Number(data.previousPriceCents),
      new_price_cents: Number(data.newPriceCents),
      policy_changed: data.policyChanged,
      new_terms_from: data.newTermsFrom.toISOString(),
    },
    ctx,
  );
}

export const seriesIdOf = (bin: Buffer): string => binToUuid(bin);

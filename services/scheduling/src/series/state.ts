import { binToUuid } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import type { SchedulingTenantDb, SeriesChangeKind, SeriesEndReason, SeriesState } from '../db.ts';
import { publishSeriesEvent, recordSeriesChange, type SeriesActor, type SeriesEventType } from './events.ts';
import { currentVersion } from './rule.ts';

type SeriesRow = SchedulingTenantDb['scheduling_series'];

export interface TransitionContext {
  readonly tenantId: string;
  readonly correlationId: string;
  readonly actor: SeriesActor;
}

export interface TransitionTarget {
  readonly state: SeriesState;
  readonly from: readonly SeriesState[];
  readonly kind: SeriesChangeKind;
  readonly event: SeriesEventType;
  readonly now: Date;
}

export interface TransitionExtra {
  readonly paused_from?: Date | null;
  readonly paused_until?: Date | null;
  readonly end_reason?: SeriesEndReason | null;
  readonly consecutive_no_shows?: number;
}

/**
 * Muda o estado da série, grava a mudança e publica o evento na transação do chamador; `from` protege
 * contra corrida (devolve `false` sem gravar nada).
 */
export async function transitionSeries(
  trx: Transaction<SchedulingTenantDb>,
  series: SeriesRow,
  ctx: TransitionContext,
  to: TransitionTarget,
  extra: TransitionExtra = {},
): Promise<boolean> {
  const r = await trx
    .updateTable('scheduling_series')
    .set({ state: to.state, updated_at: to.now, ...extra })
    .where('series_id', '=', series.series_id)
    .where('state', 'in', [...to.from])
    .executeTakeFirst();
  if (Number(r.numUpdatedRows) === 0) return false;
  const seriesId = binToUuid(series.series_id);
  await recordSeriesChange(trx, ctx.actor, { seriesId, kind: to.kind, at: to.now });
  const version = await currentVersion(trx, series.series_id);
  await publishSeriesEvent(
    trx,
    to.event,
    { seriesId, consumerId: binToUuid(series.consumer_id), state: to.state, ruleVersionId: binToUuid(version.rule_version_id) },
    ctx,
  );
  return true;
}

/**
 * Pacote esgotado ou consentimento de cobrança revogado (T043, T044; REQ-SER-003/044): a série ativa espera
 * o consumidor escolher outra forma de pagamento. As vezes já criadas ficam como estão.
 */
export async function awaitPayment(
  tenant: Kysely<SchedulingTenantDb>,
  series: SeriesRow,
  input: { readonly tenantId: string; readonly correlationId: string; readonly now: Date },
): Promise<boolean> {
  return tenant.transaction().execute((trx) =>
    transitionSeries(
      trx,
      series,
      { tenantId: input.tenantId, correlationId: input.correlationId, actor: { kind: 'system' } },
      { state: 'awaiting_payment', from: ['active'], kind: 'await_payment', event: 'scheduling.series.awaiting_payment.v1', now: input.now },
    ),
  );
}

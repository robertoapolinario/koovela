import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { packageSessionFrozen, packageSessionOf } from '../appointments/package-sessions.ts';
import { parseFrozen } from '../appointments/transition.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { assertCanAct, type OccurrenceActor } from './choose-alternative.ts';
import { publishSeriesEvent, recordSeriesChange, type SeriesActor } from './events.ts';
import { materializeSeries, type MaterializerDeps } from './materializer.ts';
import {
  closeHeldSession,
  isPackageUnavailable,
  packageTargetOf,
  paymentGate,
  reserveSession,
  returnSession,
  type HeldSession,
  type PackageTarget,
  type PaymentChoice,
} from './payment.ts';
import { currentVersion } from './rule.ts';
import { awaitPayment } from './state.ts';
import { getSeriesView, type SeriesView } from './view.ts';

export interface ChangePaymentInput extends PaymentChoice {
  readonly tenantId: string;
  readonly seriesId: string;
  readonly actor: OccurrenceActor;
  readonly correlationId: string;
}

/**
 * Troca a forma de pagamento da série (T043; REQ-SER-003/044). A série em `awaiting_payment` volta a ficar
 * ativa e completa as 4 futuras; pausada, só guarda a escolha. Com pacote, as vezes futuras ainda sem sessão
 * passam a reservar uma. Quem já tem sessão reservada em outro pacote continua com ela.
 */
export async function changeSeriesPayment(deps: MaterializerDeps, input: ChangePaymentInput): Promise<SeriesView> {
  const now = deps.now?.() ?? new Date();
  const seriesBin = uuidToBin(input.seriesId);
  const series = await deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', seriesBin).executeTakeFirst();
  if (!series) throw new AppError('series.not_found', 404);
  assertCanAct(input.actor, binToUuid(series.consumer_id), binToUuid(series.branch_id));
  if (series.state === 'ended') throw new AppError('series.not_active', 409);

  const version = await currentVersion(deps.tenant, seriesBin);
  const cardRef = await paymentGate(deps.ports, input, {
    tenantId: input.tenantId,
    consumerId: binToUuid(series.consumer_id),
    businessId: binToUuid(series.business_id),
    branchId: binToUuid(series.branch_id),
    itemKind: version.item_kind,
    itemId: binToUuid(version.item_id),
    at: now,
    byConsumer: input.actor.kind === 'consumer',
  });

  const chosen = {
    payment_mode: input.payment_mode,
    package_account_id: input.payment_mode === 'package' ? uuidToBin(input.package_account_id!) : null,
    card_authorization_ref: cardRef,
  };
  const target = packageTargetOf(input.tenantId, { ...series, ...chosen }, version);
  const held: HeldSession = { ref: target ? await reserveSession(deps.ports, target) : null };
  try {
    const actor: SeriesActor =
      input.actor.kind === 'consumer' ? { kind: 'consumer', accountId: input.actor.consumerId } : { kind: 'staff', accountId: input.actor.caller.accountId };
    const active = await deps.tenant.transaction().execute(async (trx) => {
      const live = await trx.selectFrom('scheduling_series').select('state').where('series_id', '=', seriesBin).forUpdate().executeTakeFirstOrThrow();
      if (live.state === 'ended') throw new AppError('series.not_active', 409);
      const state = live.state === 'awaiting_payment' ? 'active' : live.state;
      await trx.updateTable('scheduling_series').set({ ...chosen, state, updated_at: now }).where('series_id', '=', seriesBin).execute();
      await recordSeriesChange(trx, actor, { seriesId: input.seriesId, kind: 'change_payment', at: now });
      if (state !== live.state) {
        await publishSeriesEvent(
          trx,
          'scheduling.series.resumed.v1',
          { seriesId: input.seriesId, consumerId: binToUuid(series.consumer_id), state, ruleVersionId: binToUuid(version.rule_version_id) },
          { tenantId: input.tenantId, correlationId: input.correlationId, actor },
        );
      }
      return state === 'active';
    });

    const covered = target ? await coverFuture(deps, seriesBin, target, held, now) : true;
    if (!covered) await awaitPayment(deps.tenant, series, { tenantId: input.tenantId, correlationId: input.correlationId, now });
    else if (active) await materializeSeries(deps, { tenantId: input.tenantId, seriesId: input.seriesId, correlationId: input.correlationId, held });
  } finally {
    await closeHeldSession(deps.ports, target, held);
  }
  return (await getSeriesView(deps.tenant, input.seriesId))!;
}

/**
 * Reserva uma sessão para cada vez futura confirmada que ainda não tem. A vez 1 é o agendamento de origem,
 * com pagamento próprio. Devolve `false` quando o pacote não cobre todas.
 */
async function coverFuture(deps: MaterializerDeps, seriesBin: Buffer, target: PackageTarget, held: HeldSession, now: Date): Promise<boolean> {
  const rows = await deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .innerJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['a.appointment_id', 'a.frozen'])
    .where('o.series_id', '=', seriesBin)
    .where('o.sequence', '>', 1)
    .where('o.planned_start', '>', now)
    .where('a.state', '=', 'CONFIRMADO')
    .orderBy('o.sequence')
    .execute();
  for (const row of rows) {
    if (packageSessionOf(parseFrozen(row.frozen))) continue;
    let ref = held.ref;
    held.ref = null;
    try {
      ref ??= await reserveSession(deps.ports, target);
    } catch (err) {
      if (isPackageUnavailable(err)) return false;
      throw err;
    }
    let used = false;
    try {
      used = await attachSession(deps, row.appointment_id, ref, now);
    } finally {
      if (!used) await returnSession(deps.ports, target, ref);
    }
  }
  return true;
}

async function attachSession(
  deps: MaterializerDeps,
  appointmentBin: Buffer,
  ref: { readonly accountId: string; readonly reservationId: string },
  now: Date,
): Promise<boolean> {
  return deps.tenant.transaction().execute(async (trx) => {
    const live: Pick<SchedulingTenantDb['scheduling_appointment'], 'state' | 'frozen'> | undefined = await trx
      .selectFrom('scheduling_appointment')
      .select(['state', 'frozen'])
      .where('appointment_id', '=', appointmentBin)
      .forUpdate()
      .executeTakeFirst();
    const frozen = parseFrozen(live?.frozen);
    if (live?.state !== 'CONFIRMADO' || packageSessionOf(frozen)) return false;
    await trx
      .updateTable('scheduling_appointment')
      .set({ frozen: JSON.stringify({ ...frozen, ...packageSessionFrozen(ref.accountId, ref.reservationId) }), updated_at: now })
      .where('appointment_id', '=', appointmentBin)
      .execute();
    return true;
  });
}

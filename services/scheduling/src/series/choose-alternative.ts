import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { reachesBranch, type Caller } from '../context.ts';
import { alternativesOf, isConflict, parseAlternatives, refreshAlternatives } from './conflicts.ts';
import { recordSeriesChange, type SeriesActor } from './events.ts';
import { bookOccurrence, projectAppointment, type MaterializerDeps } from './materializer.ts';
import type { RuleVersionRow } from './rule.ts';
import { getSeriesView, type SeriesView } from './view.ts';

export type OccurrenceActor =
  | { readonly kind: 'consumer'; readonly consumerId: string }
  | { readonly kind: 'staff'; readonly caller: Caller };

/** Papéis da equipe que escolhem alternativa pela série (Recepção e acima; REQ-SER-021). */
const STAFF_ROLES = new Set(['receptionist', 'manager', 'owner', 'support']);

/**
 * "Escolher alternativa" (spec 013, T021; REQ-SER-021/022): a ocorrência em conflito vira agendamento no
 * horário escolhido, com a proteção da 008, antes do prazo de 24 h. O horário escolhido fica como horário
 * próprio da ocorrência (REQ-SER-033). Se a alternativa também ficou ocupada, devolve 409
 * `scheduling.slot_taken` e grava as alternativas novas.
 */
export async function chooseAlternative(
  deps: MaterializerDeps,
  input: {
    readonly tenantId: string;
    readonly seriesId: string;
    readonly sequence: number;
    readonly alternativeIndex: number;
    readonly actor: OccurrenceActor;
    readonly correlationId: string;
  },
): Promise<SeriesView> {
  const now = deps.now?.() ?? new Date();
  const seriesBin = uuidToBin(input.seriesId);
  const series = await deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', seriesBin).executeTakeFirst();
  if (!series) throw new AppError('series.not_found', 404);
  assertCanAct(input.actor, binToUuid(series.consumer_id), binToUuid(series.branch_id));
  if (series.state !== 'active') throw new AppError('series.not_active', 409);

  const actor: SeriesActor =
    input.actor.kind === 'consumer' ? { kind: 'consumer', accountId: input.actor.consumerId } : { kind: 'staff', accountId: input.actor.caller.accountId };

  let booked: Awaited<ReturnType<typeof bookOccurrence>> | null = null;
  try {
    booked = await deps.tenant.transaction().execute(async (trx) => {
      const occ = await trx
        .selectFrom('scheduling_series_occurrence')
        .selectAll()
        .where('series_id', '=', seriesBin)
        .where('sequence', '=', input.sequence)
        .forUpdate()
        .executeTakeFirst();
      if (!occ) throw new AppError('series.occurrence_not_found', 404);
      if (occ.state !== 'in_conflict') throw new AppError('series.occurrence_not_in_conflict', 409);
      if (occ.conflict_deadline && new Date(occ.conflict_deadline).getTime() <= now.getTime()) {
        throw new AppError('series.conflict_deadline_passed', 409);
      }
      const alternative = parseAlternatives(occ.conflict_alternatives)[input.alternativeIndex];
      if (!alternative) throw new AppError('series.alternative_not_found', 422);

      const version = (await trx
        .selectFrom('scheduling_series_rule_version')
        .selectAll()
        .where('rule_version_id', '=', occ.rule_version_id)
        .executeTakeFirstOrThrow()) as RuleVersionRow;

      const done = await bookOccurrence(deps, trx, {
        tenantId: input.tenantId,
        series,
        version,
        sequence: input.sequence,
        start: new Date(alternative.start),
        professionalId: alternative.professional_id,
        correlationId: input.correlationId,
        now,
        hasOwnTime: true,
        eventType: 'scheduling.series_occurrence.alternative_chosen.v1',
        actor,
      });
      await recordSeriesChange(trx, actor, { seriesId: input.seriesId, kind: 'choose_alternative', scope: 'this', fromSequence: input.sequence, at: now });
      return done;
    });
  } catch (err) {
    if (err instanceof AppError && String(err.code).startsWith('series.')) throw err;
    if (!isConflict(err)) throw err;
    const fresh = alternativesOf(err);
    await refreshAlternatives(deps.tenant, { seriesBin, sequence: input.sequence, alternatives: fresh, now });
    throw err;
  }

  await projectAppointment(deps, input.tenantId, binToUuid(series.consumer_id), booked.row, booked.appointmentId, booked.professionalName).catch(() => undefined);
  return (await getSeriesView(deps.tenant, input.seriesId))!;
}

export function assertCanAct(actor: OccurrenceActor, consumerId: string, branchId: string): void {
  if (actor.kind === 'consumer') {
    if (actor.consumerId !== consumerId) throw new AppError('series.not_found', 404);
    return;
  }
  if (!actor.caller.roles.some((r) => STAFF_ROLES.has(r))) throw new AppError('authz.forbidden', 403);
  if (!reachesBranch(actor.caller, branchId)) throw new AppError('series.not_found', 404);
}

import { AppError } from '@koovela/platform-errors';
import type { Kysely, Transaction } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';
import { SlotTakenError, type SlotAlternativeDto } from '../http/problem.ts';
import { publishOccurrenceEvent } from './events.ts';

/** Prazo para escolher alternativa: 24 h antes do horário original (REQ-SER-022). */
export const CONFLICT_DEADLINE_MS = 24 * 3600_000;
/** Até 3 alternativas por ocorrência em conflito (REQ-SER-021). */
export const MAX_ALTERNATIVES = 3;

export interface StoredAlternative {
  readonly start: string;
  readonly professional_id: string;
}

/** Conflito de agenda da 008/009 (horário ocupado, folga, bloqueio, exceção da filial ou fora do expediente). */
export function isConflict(err: unknown): err is AppError {
  if (err instanceof SlotTakenError) return true;
  return err instanceof AppError && err.status === 409 && String(err.code).startsWith('scheduling.') && err.code !== 'scheduling.tenant_inactive' && err.code !== 'scheduling.reschedule_not_allowed';
}

export function alternativesOf(err: unknown): readonly StoredAlternative[] {
  const list: readonly SlotAlternativeDto[] = err instanceof SlotTakenError ? err.alternatives : [];
  return list.slice(0, MAX_ALTERNATIVES).map((a) => ({ start: a.start, professional_id: a.professional_id }));
}

export function parseAlternatives(raw: unknown): StoredAlternative[] {
  if (raw === null || raw === undefined) return [];
  const value = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
  return Array.isArray(value) ? (value as StoredAlternative[]) : [];
}

/**
 * Grava a ocorrência em conflito sem ocupar a agenda (REQ-SER-020), com até 3 alternativas calculadas
 * pela 008 (REQ-SER-021) e prazo de 24 h antes do horário (REQ-SER-022). O evento
 * `scheduling.series_occurrence.in_conflict.v1` leva o aviso ao consumidor e à Recepção pela 011.
 * Devolve `false` quando a ocorrência já existia (outra execução chegou antes).
 */
export async function recordConflict(
  tenant: Kysely<SchedulingTenantDb>,
  input: {
    readonly tenantId: string;
    readonly seriesId: string;
    readonly seriesBin: Buffer;
    readonly ruleVersionId: Buffer;
    readonly sequence: number;
    readonly plannedStart: Date;
    readonly alternatives: readonly StoredAlternative[] | readonly SlotAlternativeDto[];
    readonly correlationId: string;
    readonly now: Date;
  },
): Promise<boolean> {
  return tenant.transaction().execute(async (trx) => {
    const ins = await trx
      .insertInto('scheduling_series_occurrence')
      .values({
        series_id: input.seriesBin,
        sequence: input.sequence,
        rule_version_id: input.ruleVersionId,
        planned_start: input.plannedStart,
        state: 'in_conflict',
        appointment_id: null,
        has_own_time: false,
        conflict_alternatives: JSON.stringify(input.alternatives.slice(0, MAX_ALTERNATIVES).map((a) => ({ start: a.start, professional_id: a.professional_id }))),
        conflict_deadline: new Date(input.plannedStart.getTime() - CONFLICT_DEADLINE_MS),
        skip_reason: null,
        updated_at: input.now,
      })
      .ignore()
      .executeTakeFirst();
    if (Number(ins.numInsertedOrUpdatedRows ?? 0n) === 0) return false;
    await publishOccurrenceEvent(
      trx,
      'scheduling.series_occurrence.in_conflict.v1',
      { seriesId: input.seriesId, sequence: input.sequence, appointmentId: null, plannedStart: input.plannedStart, reason: 'slot_unavailable' },
      { tenantId: input.tenantId, correlationId: input.correlationId, actor: { kind: 'system' } },
    );
    return true;
  });
}

/** Atualiza as alternativas de uma ocorrência que segue em conflito (a escolhida também ficou ocupada). */
export async function refreshAlternatives(
  trx: Transaction<SchedulingTenantDb> | Kysely<SchedulingTenantDb>,
  input: { readonly seriesBin: Buffer; readonly sequence: number; readonly alternatives: readonly StoredAlternative[]; readonly now: Date },
): Promise<void> {
  await trx
    .updateTable('scheduling_series_occurrence')
    .set({ conflict_alternatives: JSON.stringify(input.alternatives.slice(0, MAX_ALTERNATIVES)), updated_at: input.now })
    .where('series_id', '=', input.seriesBin)
    .where('sequence', '=', input.sequence)
    .where('state', '=', 'in_conflict')
    .execute();
}

/** Leva uma ocorrência que já existia para conflito, sem agendamento, com as alternativas do novo início. */
export async function markConflict(
  db: Transaction<SchedulingTenantDb> | Kysely<SchedulingTenantDb>,
  input: {
    readonly seriesBin: Buffer;
    readonly sequence: number;
    readonly ruleVersionId: Buffer;
    readonly start: Date;
    readonly alternatives: readonly StoredAlternative[];
    readonly now: Date;
  },
): Promise<void> {
  await db
    .updateTable('scheduling_series_occurrence')
    .set({
      state: 'in_conflict',
      appointment_id: null,
      planned_start: input.start,
      rule_version_id: input.ruleVersionId,
      has_own_time: false,
      conflict_alternatives: JSON.stringify(input.alternatives),
      conflict_deadline: new Date(input.start.getTime() - CONFLICT_DEADLINE_MS),
      deposit_charge: null,
      updated_at: input.now,
    })
    .where('series_id', '=', input.seriesBin)
    .where('sequence', '=', input.sequence)
    .execute();
}

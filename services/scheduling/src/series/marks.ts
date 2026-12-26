import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { reachesBranch, type Caller } from '../context.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { versionFor, type RuleVersionRow } from './rule.ts';

/** Vez de série num agendamento do profissional: a marca "série n/N" de K01 e KD1 (T048; REQ-SER-051). */
export interface SeriesMarkView {
  readonly appointment_id: string;
  readonly series_id: string;
  readonly sequence: number;
  /** Total de vezes quando a série termina por quantidade. */
  readonly occurrence_count: number | null;
}

const DAY_MS = 86_400_000;
/** A agenda do profissional começa no dia de hoje, no fuso da filial, e vai até 7 dias. */
const BEFORE_MS = DAY_MS;
const AFTER_MS = 8 * DAY_MS;

export async function listProfessionalSeriesMarks(tenant: Kysely<SchedulingTenantDb>, caller: Caller, now: Date): Promise<SeriesMarkView[]> {
  const rows = (
    await tenant
      .selectFrom('scheduling_series_occurrence as o')
      .innerJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
      .select(['o.series_id', 'o.sequence', 'a.appointment_id', 'a.branch_id'])
      .where('a.professional_id', '=', uuidToBin(caller.accountId))
      .where('a.start_at', '>=', new Date(now.getTime() - BEFORE_MS))
      .where('a.start_at', '<', new Date(now.getTime() + AFTER_MS))
      .orderBy('a.start_at')
      .execute()
  ).filter((r) => reachesBranch(caller, binToUuid(r.branch_id)));
  if (rows.length === 0) return [];
  const versions = (await tenant
    .selectFrom('scheduling_series_rule_version')
    .selectAll()
    .where('series_id', 'in', rows.map((r) => r.series_id))
    .execute()) as RuleVersionRow[];
  return rows.map((r) => {
    const rule = versionFor(versions.filter((v) => v.series_id.equals(r.series_id)), r.sequence);
    return {
      appointment_id: binToUuid(r.appointment_id),
      series_id: binToUuid(r.series_id),
      sequence: r.sequence,
      occurrence_count: rule?.ends === 'after_n' ? Number(rule.end_value) : null,
    };
  });
}

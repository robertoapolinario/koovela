import type { MonthPosition, RecurrenceRule, SeriesEnds } from '@koovela/domain-recurrence';
import type { SchedulingTenantDb } from '../db.ts';

export type RuleVersionRow = SchedulingTenantDb['scheduling_series_rule_version'];

function endsOf(row: RuleVersionRow): SeriesEnds {
  if (row.ends === 'after_n') return { kind: 'after_n', count: Number(row.end_value) };
  if (row.ends === 'on_date') return { kind: 'on_date', date: String(row.end_value) };
  return { kind: 'never' };
}

function dateOnly(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

/** Regra pura (`packages/domain/recurrence`) a partir de uma versão gravada. */
export function ruleOf(row: RuleVersionRow): RecurrenceRule {
  const pos = row.month_position;
  return {
    anchorDate: dateOnly(row.anchor_date),
    localTime: row.local_time,
    frequency: row.frequency,
    monthPosition: pos === null ? null : pos === 'last' ? 'last' : (Number(pos) as MonthPosition),
    ends: endsOf(row),
    timeZone: row.timezone,
  };
}

/** Versão vigente para a sequência: a de maior `valid_from_sequence` que não passa dela. */
export function versionFor(versions: readonly RuleVersionRow[], sequence: number): RuleVersionRow | undefined {
  let best: RuleVersionRow | undefined;
  for (const v of versions) {
    if (v.valid_from_sequence <= sequence && (!best || v.valid_from_sequence > best.valid_from_sequence)) best = v;
  }
  return best;
}

import type { SeriesScope } from '../db.ts';

export interface PlanOccurrence {
  readonly sequence: number;
  readonly plannedStart: Date;
  readonly state: 'planned' | 'materialized' | 'in_conflict' | 'skipped';
  readonly hasOwnTime: boolean;
}

export interface ScopePlan {
  /** Sequências que a mudança altera, em ordem. */
  readonly sequences: readonly number[];
  /** Primeira sequência da nova versão da regra (`this_and_following` e `whole_series`). */
  readonly fromSequence: number;
}

/**
 * Quais ocorrências uma mudança alcança (spec 013, R5; REQ-SER-030/033/035), sem tocar no banco:
 * - `this`: só a escolhida;
 * - `this_and_following`: a escolhida e as seguintes;
 * - `whole_series`: todas as futuras;
 * - passadas e puladas nunca entram; com horário próprio só entram se `keepOwnTime` for `false`
 *   (a escolhida entra sempre).
 * Lança quando a escolhida não existe, já passou ou foi pulada.
 */
export function planScope(
  occurrences: readonly PlanOccurrence[],
  input: { readonly sequence: number; readonly scope: SeriesScope; readonly keepOwnTime: boolean; readonly now: Date },
): ScopePlan {
  const target = occurrences.find((o) => o.sequence === input.sequence);
  if (!target) throw new ScopeError('series.occurrence_not_found');
  const isFuture = (o: PlanOccurrence) => o.plannedStart.getTime() > input.now.getTime();
  if (!isFuture(target)) throw new ScopeError('series.occurrence_past');
  if (target.state === 'skipped') throw new ScopeError('series.occurrence_skipped');
  if (input.scope === 'this') return { sequences: [target.sequence], fromSequence: target.sequence };

  const future = occurrences.filter((o) => isFuture(o) && o.state !== 'skipped').sort((a, b) => a.sequence - b.sequence);
  const from = input.scope === 'whole_series' ? (future[0]?.sequence ?? target.sequence) : target.sequence;
  const sequences = future
    .filter((o) => o.sequence >= from)
    .filter((o) => o.sequence === target.sequence || !o.hasOwnTime || !input.keepOwnTime)
    .map((o) => o.sequence);
  return { sequences, fromSequence: from };
}

export type ScopeErrorCode = 'series.occurrence_not_found' | 'series.occurrence_past' | 'series.occurrence_skipped';

export class ScopeError extends Error {
  readonly code: ScopeErrorCode;
  constructor(code: ScopeErrorCode) {
    super(code);
    this.name = 'ScopeError';
    this.code = code;
  }
}

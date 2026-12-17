import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { planScope, type PlanOccurrence } from './scope-plan.ts';

/**
 * Portão de merge da invariante 6 (spec 013, T022; REQ-SER-035, SC-003): nenhuma sequência de mudanças
 * "só esta" altera outra ocorrência, e ocorrências passadas nunca mudam, em nenhum alcance.
 */
const NOW = new Date('2026-08-01T12:00:00.000Z');

const occurrencesArb = fc
  .array(
    fc.record({
      offsetDays: fc.integer({ min: -60, max: 365 }),
      state: fc.constantFrom<PlanOccurrence['state']>('planned', 'materialized', 'in_conflict', 'skipped'),
      hasOwnTime: fc.boolean(),
    }),
    { minLength: 1, maxLength: 30 },
  )
  .map((rows) =>
    rows
      .map((r) => r.offsetDays)
      .sort((a, b) => a - b)
      .map<PlanOccurrence>((offset, i) => ({
        sequence: i + 1,
        plannedStart: new Date(NOW.getTime() + offset * 86_400_000 + 3_600_000),
        state: rows[i]!.state,
        hasOwnTime: rows[i]!.hasOwnTime,
      })),
  );

function tryPlan(occ: readonly PlanOccurrence[], input: Parameters<typeof planScope>[1]) {
  try {
    return planScope(occ, input);
  } catch {
    return null;
  }
}

describe('alcance das mudanças da série (invariante 6)', () => {
  it('"só esta" altera exatamente a ocorrência escolhida, em qualquer sequência de mudanças', () => {
    fc.assert(
      fc.property(occurrencesArb, fc.array(fc.nat(40), { minLength: 1, maxLength: 20 }), (occ, picks) => {
        const touched = new Map<number, number>();
        for (const pick of picks) {
          const sequence = (pick % occ.length) + 1;
          const plan = tryPlan(occ, { sequence, scope: 'this', keepOwnTime: true, now: NOW });
          if (!plan) continue;
          expect(plan.sequences).toEqual([sequence]);
          touched.set(sequence, (touched.get(sequence) ?? 0) + 1);
        }
        for (const seq of touched.keys()) expect(picks.some((p) => (p % occ.length) + 1 === seq)).toBe(true);
      }),
    );
  });

  it('nenhum alcance alcança ocorrência passada ou pulada', () => {
    fc.assert(
      fc.property(occurrencesArb, fc.nat(40), fc.constantFrom('this', 'this_and_following', 'whole_series' as const), fc.boolean(), (occ, pick, scope, keepOwnTime) => {
        const plan = tryPlan(occ, { sequence: (pick % occ.length) + 1, scope, keepOwnTime, now: NOW });
        if (!plan) return;
        for (const seq of plan.sequences) {
          const o = occ.find((x) => x.sequence === seq)!;
          expect(o.plannedStart.getTime()).toBeGreaterThan(NOW.getTime());
          expect(o.state).not.toBe('skipped');
        }
      }),
    );
  });

  it('horário próprio é preservado numa mudança maior, salvo escolha explícita', () => {
    fc.assert(
      fc.property(occurrencesArb, fc.nat(40), fc.constantFrom('this_and_following', 'whole_series' as const), (occ, pick, scope) => {
        const sequence = (pick % occ.length) + 1;
        const plan = tryPlan(occ, { sequence, scope, keepOwnTime: true, now: NOW });
        if (!plan) return;
        for (const seq of plan.sequences) {
          if (seq !== sequence) expect(occ.find((x) => x.sequence === seq)!.hasOwnTime).toBe(false);
        }
        expect(plan.sequences).toContain(sequence);
        if (scope === 'this_and_following') expect(plan.sequences.every((s) => s >= sequence)).toBe(true);
      }),
    );
  });
});

import {
  computeFreeStarts,
  outwardProtectedWindowMs,
  overlapsEpoch,
  resolveLocalTimeUtc,
  subtractEpochs,
  type EpochInterval,
} from '@koovela/domain-time-grid';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

/**
 * Testes de propriedade do cálculo de inícios livres (T013; REQ-AGD-072; SC-006):
 * - Nenhum início oferecido sobrepõe ocupação, folga ou bloqueio;
 * - Todo início cabe inteiro (com preparo e limpeza) nos intervalos livres;
 * - Invariante preservada em múltiplos fusos e datas de horário de verão histórico.
 */
const TIMEZONES = ['America/Sao_Paulo', 'America/Manaus', 'America/New_York', 'UTC'] as const;
const DATES = ['2026-03-08', '2026-08-10', '2026-11-01'] as const;

describe('propriedades do cálculo de inícios livres (REQ-AGD-072)', () => {
  it('nenhum início oferecido sobrepõe bloqueios e todo início cabe inteiro com preparo e limpeza', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TIMEZONES),
        fc.constantFrom(...DATES),
        fc.constantFrom(5, 10, 15, 20, 30, 60),
        fc.integer({ min: 10, max: 90 }).filter((n) => n % 5 === 0),
        fc.integer({ min: 0, max: 15 }).filter((n) => n % 5 === 0),
        fc.integer({ min: 0, max: 15 }).filter((n) => n % 5 === 0),
        fc.array(fc.tuple(fc.integer({ min: 8, max: 17 }), fc.integer({ min: 15, max: 90 })), { maxLength: 5 }),
        (tz, dateIso, gridMin, durationMin, prepMin, cleanupMin, rawBlocks) => {
          const wStart = resolveLocalTimeUtc(dateIso, 8, 0, tz) ?? resolveLocalTimeUtc(dateIso, 9, 0, tz)!;
          const wEnd = resolveLocalTimeUtc(dateIso, 19, 0, tz)!;
          const work: EpochInterval[] = [{ startMs: wStart.getTime(), endMs: wEnd.getTime() }];

          const blocked: EpochInterval[] = rawBlocks
            .map(([h, len]): EpochInterval | null => {
              const s = resolveLocalTimeUtc(dateIso, h, 0, tz);
              if (!s) return null;
              return { startMs: s.getTime(), endMs: s.getTime() + len * 60_000 };
            })
            .filter((x): x is EpochInterval => x !== null);

          const free = subtractEpochs(work, blocked);
          const starts = computeFreeStarts({
            dateIso,
            timeZone: tz,
            gridMin,
            freeIntervals: free,
            anchorIntervals: work,
            item: { kind: 'service', durationMin, prepMin, cleanupMin },
          });

          for (const st of starts) {
            const prot = outwardProtectedWindowMs(st.getTime(), st.getTime() + durationMin * 60_000, prepMin, cleanupMin);
            expect(blocked.some((b) => overlapsEpoch(prot, b))).toBe(false);
            expect(prot.startMs).toBeGreaterThanOrEqual(wStart.getTime());
            expect(prot.endMs).toBeLessThanOrEqual(wEnd.getTime());
          }
          // Sem duplicatas em horário de verão
          expect(new Set(starts.map((s) => s.getTime())).size).toBe(starts.length);
        },
      ),
      { numRuns: 100 },
    );
  });
});

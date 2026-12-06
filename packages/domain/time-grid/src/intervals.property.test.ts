import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CELL_MS,
  cellsForProtectedMs,
  computeComboWindowsMs,
  containsEpoch,
  intersectEpochs,
  mergeEpochs,
  outwardProtectedWindowMs,
  overlapsEpoch,
  subtractEpochs,
  type EpochInterval,
} from './index.ts';

/**
 * Testes de propriedade das funções puras de intervalos e células de 5 min (T005 / REQ-AGD-023 / REQ-AGD-072).
 */
const BASE = Date.UTC(2026, 7, 10, 0, 0, 0);

const arbEpoch = fc
  .tuple(fc.integer({ min: 0, max: 60 * 24 }), fc.integer({ min: 1, max: 240 }))
  .map(([offsetMin, lenMin]): EpochInterval => ({
    startMs: BASE + offsetMin * 60_000,
    endMs: BASE + (offsetMin + lenMin) * 60_000,
  }));

describe('intervals & cells (propriedades)', () => {
  it('mergeEpochs produz intervalos estritamente crescentes, disjuntos e equivalentes', () => {
    fc.assert(
      fc.property(fc.array(arbEpoch, { maxLength: 15 }), (raw) => {
        const merged = mergeEpochs(raw);
        for (let i = 0; i < merged.length; i += 1) {
          const cur = merged[i]!;
          expect(cur.endMs).toBeGreaterThan(cur.startMs);
          if (i > 0) {
            expect(cur.startMs).toBeGreaterThan(merged[i - 1]!.endMs);
          }
        }
        // Todo intervalo de entrada cabe integralmente em algum intervalo fundido
        for (const r of raw) {
          expect(merged.some((m) => containsEpoch(m, r))).toBe(true);
        }
      }),
    );
  });

  it('intersectEpochs está contida tanto em A quanto em B', () => {
    fc.assert(
      fc.property(fc.array(arbEpoch, { maxLength: 10 }), fc.array(arbEpoch, { maxLength: 10 }), (a, b) => {
        const inter = intersectEpochs(a, b);
        const ma = mergeEpochs(a);
        const mb = mergeEpochs(b);
        for (const r of inter) {
          expect(ma.some((x) => containsEpoch(x, r))).toBe(true);
          expect(mb.some((x) => containsEpoch(x, r))).toBe(true);
        }
      }),
    );
  });

  it('subtractEpochs nunca sobrepõe o conjunto subtraído e preserva a parte restante da base', () => {
    fc.assert(
      fc.property(fc.array(arbEpoch, { maxLength: 10 }), fc.array(arbEpoch, { maxLength: 10 }), (base, cut) => {
        const diff = subtractEpochs(base, cut);
        const mBase = mergeEpochs(base);
        const mCut = mergeEpochs(cut);
        for (const d of diff) {
          expect(mBase.some((b) => containsEpoch(b, d))).toBe(true);
          expect(mCut.some((c) => overlapsEpoch(d, c))).toBe(false);
        }
      }),
    );
  });

  it('outwardProtectedWindowMs arredonda para fora em 5 min e cobre shown + prep + cleanup', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 60 * 24 }),
        fc.integer({ min: 1, max: 180 }),
        fc.integer({ min: 0, max: 30 }),
        fc.integer({ min: 0, max: 30 }),
        (startMin, durMin, prepMin, cleanupMin) => {
          const shownStart = BASE + startMin * 60_000;
          const shownEnd = shownStart + durMin * 60_000;
          const prot = outwardProtectedWindowMs(shownStart, shownEnd, prepMin, cleanupMin);

          expect(prot.startMs % CELL_MS).toBe(0);
          expect(prot.endMs % CELL_MS).toBe(0);
          expect(prot.startMs).toBeLessThanOrEqual(shownStart - prepMin * 60_000);
          expect(prot.endMs).toBeGreaterThanOrEqual(shownEnd + cleanupMin * 60_000);

          const cells = cellsForProtectedMs(prot.startMs, prot.endMs);
          expect(cells.length).toBe((prot.endMs - prot.startMs) / CELL_MS);
          expect(cells[0]!.getTime()).toBe(prot.startMs);
          expect(cells[cells.length - 1]!.getTime() + CELL_MS).toBe(prot.endMs);
        },
      ),
    );
  });

  it('combo aplica preparo só antes da 1ª etapa e limpeza só depois da última', () => {
    const start = BASE + 9 * 3600_000;
    const combo = computeComboWindowsMs(
      start,
      [
        { durationMin: 30, prepMin: 5, cleanupMin: 0 },
        { durationMin: 45, prepMin: 0, cleanupMin: 10 },
      ],
      15,
    );
    expect(combo.shownStartMs).toBe(start);
    expect(combo.shownEndMs).toBe(start + (30 + 15 + 45) * 60_000);
    expect(combo.protectedStartMs).toBe(start - 5 * 60_000);
    expect(combo.protectedEndMs).toBe(start + (30 + 15 + 45 + 10) * 60_000);
    expect(combo.steps).toHaveLength(2);
    expect(combo.steps[0]!.protectedEndMs).toBe(start + 30 * 60_000);
    expect(combo.steps[1]!.protectedStartMs).toBe(start + 45 * 60_000);
  });
});

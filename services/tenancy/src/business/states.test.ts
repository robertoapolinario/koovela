import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { BranchState, BusinessState } from '../db.ts';
import { assertBranchTransition, assertBusinessTransition, BRANCH_TRANSITIONS, BUSINESS_TRANSITIONS } from './states.ts';

// T017 — transições de data-model.md §4, com propriedade: `closed` não volta; rascunho só publica.
describe('estados do negócio e da filial', () => {
  it('negócio: draft → published ↔ unpublished; nada volta a draft', () => {
    expect(() => assertBusinessTransition('draft', 'published')).not.toThrow();
    expect(() => assertBusinessTransition('published', 'unpublished')).not.toThrow();
    expect(() => assertBusinessTransition('unpublished', 'published')).not.toThrow();
    expect(() => assertBusinessTransition('published', 'draft')).toThrow(expect.objectContaining({ code: 'tenancy.invalid_transition' }));
    expect(() => assertBusinessTransition('draft', 'unpublished')).toThrow();
  });

  it('propriedade: depois de `closed`, nenhuma sequência de transições muda a filial', () => {
    const states = Object.keys(BRANCH_TRANSITIONS) as BranchState[];
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...states), { maxLength: 20 }), (path) => {
        let s: BranchState = 'draft';
        for (const to of path) {
          try {
            assertBranchTransition(s, to);
            s = to;
          } catch {
            // transição inválida: o estado não muda
          }
        }
        if (path.includes('closed') && s === 'closed') for (const to of states) expect(() => assertBranchTransition('closed', to)).toThrow();
      }),
    );
    expect(Object.values(BUSINESS_TRANSITIONS).flat()).not.toContain<BusinessState>('draft');
  });
});

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { candidates, formatValid, normalizeSlug, slugProblem } from './normalize.ts';

// T006 — normalizador e validador do slug (REQ-NEG-040; research R2).
const terms = { reserved: new Set(['app', 'painel', 'api']), offensive: new Set(['merda']) };

describe('slug', () => {
  it('NFD sem acentos, minúsculas, hífen no lugar de espaço e de símbolos, sem hífen nas pontas', () => {
    expect(normalizeSlug('  Estúdio Bela & Cia — Moema ')).toBe('estudio-bela-cia-moema');
    expect(normalizeSlug('--Ação--Ótima--')).toBe('acao-otima');
    expect(normalizeSlug('ÇÃO')).toBe('cao');
  });

  it('3 a 50 caracteres, só [a-z0-9-], sem hífen duplo nem nas pontas', () => {
    expect(formatValid('ab')).toBe(false);
    expect(formatValid('a'.repeat(51))).toBe(false);
    expect(formatValid('abc')).toBe(true);
    expect(formatValid('a--b')).toBe(false);
    expect(formatValid('-abc')).toBe(false);
    expect(formatValid('Abc')).toBe(false);
  });

  it('recusa reservados, ofensivos (palavra inteira) e números com cara de CPF ou celular', () => {
    expect(slugProblem('app', terms)).toBe('reserved');
    expect(slugProblem('studio-merda', terms)).toBe('offensive');
    expect(slugProblem('apple-studio', terms)).toBeNull();
    expect(slugProblem('ana-11987654321', terms)).toBe('invalid_format');
    expect(slugProblem('barbearia-123', terms)).toBeNull();
  });

  it('propriedade: o normalizado nunca tem acento, maiúscula, hífen nas pontas ou mais de 50 caracteres', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (s) => {
        const n = normalizeSlug(s);
        expect(n).toMatch(/^[a-z0-9-]*$/);
        expect(n.length).toBeLessThanOrEqual(50);
        expect(n.startsWith('-') || n.endsWith('-') || n.includes('--')).toBe(false);
      }),
    );
  });

  it('sugestões válidas e diferentes da base', () => {
    const c = candidates('Studio Bela', ['moema']);
    expect(c[0]).toBe('studio-bela-moema');
    expect(c.every(formatValid)).toBe(true);
    expect(c).not.toContain('studio-bela');
  });
});

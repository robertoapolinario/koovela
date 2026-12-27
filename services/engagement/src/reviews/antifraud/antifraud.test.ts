import { describe, expect, it } from 'vitest';
import { isSpike, localDay } from './antifraud.ts';

describe('pico de avaliações (REQ-AVA-041)', () => {
  it('abaixo do mínimo do dia nunca é pico, mesmo num negócio sem histórico', () => {
    expect(isSpike(4, 0, 5)).toBe(false);
    expect(isSpike(5, 0, 5)).toBe(true);
  });

  it('só acima de 3 vezes a média dos 90 dias; exatamente 3 vezes não basta', () => {
    // 180 em 90 dias: média de 2 por dia.
    expect(isSpike(6, 180, 5)).toBe(false);
    expect(isSpike(7, 180, 5)).toBe(true);
  });

  it('o dia é o da filial, não o de Londres', () => {
    expect(localDay(new Date('2026-11-28T02:59:00Z'), 'America/Sao_Paulo')).toBe('2026-11-27');
    expect(localDay(new Date('2026-11-28T03:00:00Z'), 'America/Sao_Paulo')).toBe('2026-11-28');
  });
});

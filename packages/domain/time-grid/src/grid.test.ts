import { describe, expect, it } from 'vitest';
import {
  computeFreeStarts,
  localDayRangeUtc,
  resolveLocalTimeUtc,
  subtractEpochs,
} from './index.ts';

/**
 * Testes da grade de horários e tratamento de horário de verão (T006; REQ-AGD-002/006).
 */
describe('grade local e DST (REQ-AGD-002/006)', () => {
  it('alinha inícios ao começo do intervalo de trabalho com passo configurável (5, 10, 15, 20, 30, 60)', () => {
    const start = resolveLocalTimeUtc('2026-08-10', 9, 10, 'America/Sao_Paulo')!;
    const end = resolveLocalTimeUtc('2026-08-10', 11, 10, 'America/Sao_Paulo')!;
    const free = [{ startMs: start.getTime(), endMs: end.getTime() }];

    const starts20 = computeFreeStarts({
      dateIso: '2026-08-10',
      timeZone: 'America/Sao_Paulo',
      gridMin: 20,
      freeIntervals: free,
      item: { kind: 'service', durationMin: 40, prepMin: 0, cleanupMin: 0 },
    });
    expect(starts20.map((d) => d.toISOString())).toEqual([
      '2026-08-10T12:10:00.000Z', // 09:10 BRT
      '2026-08-10T12:30:00.000Z', // 09:30 BRT
      '2026-08-10T12:50:00.000Z', // 09:50 BRT
      '2026-08-10T13:10:00.000Z', // 10:10 BRT
      '2026-08-10T13:30:00.000Z', // 10:30 BRT (10:30 + 40 = 11:10)
    ]);
  });

  it('omite hora inexistente em pulo de horário de verão (America/New_York spring-forward 2026-03-08)', () => {
    // Em 2026-03-08, NY pula de 01:59 EST (-05:00) para 03:00 EDT (-04:00) — 02:00..02:59 não existem.
    expect(resolveLocalTimeUtc('2026-03-08', 2, 0, 'America/New_York')).toBeNull();
    expect(resolveLocalTimeUtc('2026-03-08', 2, 30, 'America/New_York')).toBeNull();
    expect(resolveLocalTimeUtc('2026-03-08', 3, 0, 'America/New_York')?.toISOString()).toBe('2026-03-08T07:00:00.000Z');

    const { start, end } = localDayRangeUtc('2026-03-08', 'America/New_York');
    const free = [
      {
        startMs: resolveLocalTimeUtc('2026-03-08', 1, 0, 'America/New_York')!.getTime(),
        endMs: resolveLocalTimeUtc('2026-03-08', 4, 0, 'America/New_York')!.getTime(),
      },
    ];
    expect(start.getTime()).toBeLessThan(end.getTime());

    const starts = computeFreeStarts({
      dateIso: '2026-03-08',
      timeZone: 'America/New_York',
      gridMin: 30,
      freeIntervals: free,
      item: { kind: 'service', durationMin: 30, prepMin: 0, cleanupMin: 0 },
    });
    // 01:00 EST (06:00Z), 01:30 EST (06:30Z), [pula 02:00 e 02:30], 03:00 EDT (07:00Z), 03:30 EDT (07:30Z)
    expect(starts.map((s) => s.toISOString())).toEqual([
      '2026-03-08T06:00:00.000Z',
      '2026-03-08T06:30:00.000Z',
      '2026-03-08T07:00:00.000Z',
      '2026-03-08T07:30:00.000Z',
    ]);
  });

  it('oferece hora ambígua uma única vez no fim do horário de verão (America/New_York fall-back 2026-11-01)', () => {
    // Em 2026-11-01, 01:00..01:59 ocorre duas vezes (05:00Z EDT e 06:00Z EST).
    const t0130 = resolveLocalTimeUtc('2026-11-01', 1, 30, 'America/New_York')!;
    expect(t0130.toISOString()).toBe('2026-11-01T05:30:00.000Z'); // sempre a 1ª ocorrência

    const free = [
      {
        startMs: resolveLocalTimeUtc('2026-11-01', 0, 0, 'America/New_York')!.getTime(),
        endMs: resolveLocalTimeUtc('2026-11-01', 3, 0, 'America/New_York')!.getTime(),
      },
    ];
    const starts = computeFreeStarts({
      dateIso: '2026-11-01',
      timeZone: 'America/New_York',
      gridMin: 30,
      freeIntervals: free,
      item: { kind: 'service', durationMin: 30, prepMin: 0, cleanupMin: 0 },
    });
    // Todos os instantes UTC são estritamente únicos
    expect(new Set(starts.map((s) => s.getTime())).size).toBe(starts.length);
  });

  it('impede início quando preparo ou limpeza ultrapassa o intervalo livre', () => {
    const work = [
      {
        startMs: resolveLocalTimeUtc('2026-08-10', 9, 0, 'America/Sao_Paulo')!.getTime(),
        endMs: resolveLocalTimeUtc('2026-08-10', 10, 0, 'America/Sao_Paulo')!.getTime(),
      },
    ];
    const occupied = [
      {
        startMs: resolveLocalTimeUtc('2026-08-10', 9, 45, 'America/Sao_Paulo')!.getTime(),
        endMs: resolveLocalTimeUtc('2026-08-10', 10, 0, 'America/Sao_Paulo')!.getTime(),
      },
    ];
    const free = subtractEpochs(work, occupied);
    const starts = computeFreeStarts({
      dateIso: '2026-08-10',
      timeZone: 'America/Sao_Paulo',
      gridMin: 15,
      freeIntervals: free,
      item: { kind: 'service', durationMin: 30, prepMin: 5, cleanupMin: 5 },
    });
    // 09:00 precisaria de [08:55, 09:35) (08:55 está fora de work!)
    // 09:15 precisa de [09:10, 09:50) -> 09:50 colide com ocupado às 09:45 -> 0 inícios possíveis
    expect(starts).toEqual([]);
  });
});

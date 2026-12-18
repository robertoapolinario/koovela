import { describe, expect, it } from 'vitest';
import { staleCutoff } from './job.ts';

// SC-005: nenhuma divergência aberta por mais de 2 dias úteis.
describe('staleCutoff', () => {
  it('em dia de semana sem fim de semana no meio, volta 2 dias', () => {
    // quinta-feira → terça-feira
    expect(staleCutoff(new Date('2026-12-17T12:00:00Z')).toISOString()).toBe('2026-12-15T12:00:00.000Z');
  });

  it('pula sábado e domingo', () => {
    // segunda-feira → quinta-feira anterior
    expect(staleCutoff(new Date('2026-12-21T09:00:00Z')).toISOString()).toBe('2026-12-17T09:00:00.000Z');
    // terça-feira → sexta-feira anterior
    expect(staleCutoff(new Date('2026-12-22T09:00:00Z')).toISOString()).toBe('2026-12-18T09:00:00.000Z');
  });

  it('no domingo conta a partir de sexta', () => {
    // domingo → quinta-feira
    expect(staleCutoff(new Date('2026-12-20T10:00:00Z')).toISOString()).toBe('2026-12-17T10:00:00.000Z');
  });
});

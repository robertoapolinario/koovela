import { describe, expect, it } from 'vitest';
import { localDateIso } from './local-date.ts';

describe('localDateIso (#256)', () => {
  it('mantém a data local em America/Sao_Paulo após 21h (quando UTC já virou o dia seguinte)', () => {
    const after21hBrt = new Date('2026-12-29T01:30:00.000Z');
    expect(localDateIso(after21hBrt, 'America/Sao_Paulo')).toBe('2026-12-28');
  });
});

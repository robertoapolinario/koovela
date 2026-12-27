import { describe, expect, it } from 'vitest';
import { authorDisplay, serviceMonth, tagsFor } from './rules.ts';

describe('nome do autor (REQ-AVA-014)', () => {
  it.each([
    ['Ana Souza', true, 'Ana S.'],
    ['  maria  da silva ', true, 'maria S.'],
    ['Júlia', true, 'Júlia'],
    ['Ana Souza', false, 'cliente Koovela'],
    ['', true, 'cliente Koovela'],
  ])('%j com o nome ligado=%s vira %j', (name, show, expected) => {
    expect(authorDisplay(name, show)).toBe(expected);
  });
});

it('"Preço justo" só fica de fora em saúde (D66)', () => {
  expect(tagsFor(false)).toEqual(['result', 'punctuality', 'service', 'ambience', 'hygiene', 'fair_price']);
  expect(tagsFor(true)).toEqual(['result', 'punctuality', 'service', 'ambience', 'hygiene']);
});

it('o mês do atendimento é o do fuso da filial', () => {
  expect(serviceMonth(new Date('2026-12-01T02:30:00Z'), 'America/Sao_Paulo')).toBe('2026-11');
  expect(serviceMonth(new Date('2026-12-01T02:30:00Z'), 'UTC')).toBe('2026-12');
});

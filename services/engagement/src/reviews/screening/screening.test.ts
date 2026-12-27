import { describe, expect, it } from 'vitest';
import { INITIAL_TERMS } from '../../../seeds/moderation-terms.ts';
import { maskPersonalData } from './personal-data.ts';
import { screen } from './screening.ts';

const terms = { ...INITIAL_TERMS, spike_min: 5 };
const outsideHealth = (text: string) => screen(text, terms, false);

describe('triagem do comentário (REQ-AVA-031)', () => {
  it.each(['Que IDIOTA!', 'dono é um otário', 'filho   da\nputa'])('retém ofensa: %s', (text) => {
    expect(outsideHealth(text)).toBe('offensive');
  });

  it.each([
    'liga pra ela: (11) 98765-4321',
    'whats 11987654321',
    '+55 11 98765 4321',
    'fixo 11 3456-7890',
    'só o 98765-4321',
    'escreve para bia.lopes@example.com',
    'o CPF dela é 529.982.247-25',
    'cpf 52998224725',
    'mora na Rua das Flores, 123',
    'Av. Paulista nº 1000',
    'CEP 01310-100',
  ])('retém dado pessoal: %s', (text) => {
    expect(outsideHealth(text)).toBe('personal_data');
  });

  it.each(['Pediram meu laudo', 'ela não perguntou da ALERGIA', 'sem receita médica'])('fora da saúde, retém termo de saúde: %s', (text) => {
    expect(outsideHealth(text)).toBe('health_terms');
  });

  it('em saúde, falar do próprio tratamento não retém; ofensa e dado pessoal retêm (D66)', () => {
    expect(screen('O diagnóstico e a receita médica vieram certos', terms, true)).toBeNull();
    expect(screen('O laudo saiu, seu idiota', terms, true)).toBe('offensive');
    expect(screen('O laudo saiu, me liga no 11 98765-4321', terms, true)).toBe('personal_data');
  });

  it.each([
    'Péssimo atendimento, nunca mais volto. Nota 1.',
    'A disputa pela vaga no estacionamento é grande',
    'Paguei R$ 150,00 no dia 28/11/2026 às 14:30',
    'Atendem na Rua Augusta, adorei',
    'Fica na avenida, 10 minutos do metrô',
    'Esperei 2026 inteiro por isso',
    '123.456.789-00 é o número do pedido',
  ])('crítica e texto comum passam: %s', (text) => {
    expect(outsideHealth(text)).toBeNull();
  });

  it('sem comentário, não há o que reter; termo novo vale sem acento', () => {
    expect(screen(null, terms, false)).toBeNull();
    expect(screen('que picareta', { offensive: ['Picaretá'], health: [], spike_min: 5 }, false)).toBe('offensive');
    expect(screen('qualquer coisa', { offensive: [], health: [], spike_min: 5 }, false)).toBeNull();
  });
});

it('a moderação vê o texto com os dados pessoais cobertos', () => {
  const text = 'Falem com a Bia no (11) 98765-4321 ou bia@example.com, foi ótimo';
  const masked = maskPersonalData(text);
  expect(masked).toHaveLength(text.length);
  expect(masked).toMatch(/^Falem com a Bia no .*21 ou .*om, foi ótimo$/u);
  expect(masked).not.toMatch(/98765|4321|bia@|example/u);
});

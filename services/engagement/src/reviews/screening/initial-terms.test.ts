import { describe, expect, it } from 'vitest';
import { INITIAL_MODERATION_TERMS } from './initial-terms.ts';
import { screen } from './screening.ts';

describe('lista inicial da triagem (spec 016, R6)', () => {
  it('contém exatamente 40 termos ofensivos e 12 termos de saúde', () => {
    expect(new Set(INITIAL_MODERATION_TERMS.offensive).size).toBe(40);
    expect(new Set(INITIAL_MODERATION_TERMS.health).size).toBe(12);
    expect(INITIAL_MODERATION_TERMS.spike_min).toBe(5);
  });

  it.each([
    ['ATENDENTE OTÁRIO', 'offensive'],
    ['atendente otario', 'offensive'],
    ['Cuzão, demorou muito', 'offensive'],
    ['CUZAO!', 'offensive'],
    ['VÁ SE FODER', 'offensive'],
    ['filho da puta', 'offensive'],
    ['FODA-SE o horário', 'offensive'],
    ['CÂNCER de pele', 'health_terms'],
    ['cancer de pele', 'health_terms'],
    ['Recebi o DIAGNÓSTICO hoje', 'health_terms'],
    ['diagnostico errado', 'health_terms'],
    ['Estou GRÁVIDA', 'health_terms'],
    ['gravida de 5 meses', 'health_terms'],
    ['Tenho DEPRESSÃO', 'health_terms'],
    ['Tratamento de QUIMIOTERAPIA', 'health_terms'],
    ['Tenho HIV.', 'health_terms'],
    ['Receita Médica vencida', 'health_terms'],
  ] as const)('acento e maiúscula não mudam o resultado (%s → %s)', (comment, expected) => {
    expect(screen(comment, INITIAL_MODERATION_TERMS, false)).toBe(expected);
  });

  it.each([
    'A disputa pelo horário foi tranquila',
    'Esqueci o computador na recepção',
    'O deputado visitou a clínica',
    'Arquivamento de fichas rápido',
    'Gostei do macacão da atendente',
    'Levei uma porrada de elogios',
    'O unicórnio da decoração é lindo',
    'A gatinha bichano dormiu no sofá',
  ])('só palavra inteira conta: "%s" não é retido', (comment) => {
    expect(screen(comment, INITIAL_MODERATION_TERMS, false)).toBeNull();
  });

  it('termos de saúde não valem em estabelecimento de saúde, mas ofensas continuam retendo', () => {
    for (const term of INITIAL_MODERATION_TERMS.health) {
      expect(screen(`Comentei sobre ${term} na consulta`, INITIAL_MODERATION_TERMS, false)).toBe('health_terms');
      expect(screen(`Comentei sobre ${term} na consulta`, INITIAL_MODERATION_TERMS, true)).toBeNull();
    }
    expect(screen('Que OTÁRIO, falou do meu diagnóstico', INITIAL_MODERATION_TERMS, true)).toBe('offensive');
  });
});

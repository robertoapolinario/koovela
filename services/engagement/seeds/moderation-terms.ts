/**
 * Primeira versão das listas da triagem (spec 016, REQ-AVA-031). A Gestão as mantém na G31, com uma versão nova a cada
 * mudança. Sem acento e em minúsculas, como a comparação; só termos que não têm uso comum numa avaliação honesta.
 */
export const INITIAL_TERMS = {
  offensive: [
    'arrombada', 'arrombado', 'babaca', 'baitola', 'bicha', 'boiola', 'buceta', 'cacete', 'caralho', 'corno', 'cretina', 'cretino',
    'cuzao', 'desgracada', 'desgracado', 'escrota', 'escroto', 'filha da puta', 'filho da puta', 'foda-se', 'idiota', 'imbecil',
    'macaca', 'macaco', 'merda', 'mongol', 'otaria', 'otario', 'porra', 'puta', 'puto', 'retardada', 'retardado',
    'sapatao', 'traveco', 'vadia', 'vagabunda', 'vagabundo', 'va se foder', 'viado',
  ],
  health: ['alergia', 'cancer', 'depressao', 'diabetes', 'diagnostico', 'gestante', 'gravida', 'gravidez', 'hiv', 'laudo', 'quimioterapia', 'receita medica'],
} as const;

/** Pico de avaliações: abaixo deste número no dia, nunca retém (D66). */
export const INITIAL_SPIKE_MIN = 5;

/**
 * Sugestões iniciais de serviço por categoria da DF 4.1 (T007; REQ-CAT-004):
 * nome, descrição curta e duração típica em múltiplos de 5 min, SEM preço.
 * Os códigos `vertical_code` correspondem exatamente a `services/tenancy/seeds/verticals.ts`.
 */
export interface SuggestionSeed {
  readonly vertical_code: string;
  readonly name: string;
  readonly short_description: string;
  readonly typical_duration_min: number;
  readonly position: number;
}

export const SUGGESTIONS: readonly SuggestionSeed[] = [
  // Cluster A — Beleza e estética
  { vertical_code: 'barbershop', name: 'Corte masculino', short_description: 'Corte com tesoura ou máquina e acabamento.', typical_duration_min: 30, position: 1 },
  { vertical_code: 'barbershop', name: 'Barba completa', short_description: 'Modelagem, toalha quente e finalização.', typical_duration_min: 30, position: 2 },
  { vertical_code: 'barbershop', name: 'Corte + barba', short_description: 'Corte masculino alinhado com barba completa.', typical_duration_min: 60, position: 3 },
  { vertical_code: 'barbershop', name: 'Acabamento (pezinho)', short_description: 'Acerto de contornos e nuca entre cortes.', typical_duration_min: 15, position: 4 },

  { vertical_code: 'hair_salon', name: 'Corte feminino', short_description: 'Lavagem, corte e finalização.', typical_duration_min: 60, position: 1 },
  { vertical_code: 'hair_salon', name: 'Escova modeladora', short_description: 'Lavagem e escova com acabamento natural.', typical_duration_min: 45, position: 2 },
  { vertical_code: 'hair_salon', name: 'Hidratação capilar', short_description: 'Tratamento nutritivo para brilho e maciez.', typical_duration_min: 45, position: 3 },

  { vertical_code: 'nails', name: 'Manicure tradicional', short_description: 'Cutilagem e esmaltação nas mãos.', typical_duration_min: 45, position: 1 },
  { vertical_code: 'nails', name: 'Pedicure tradicional', short_description: 'Cutilagem, hidratação e esmaltação nos pés.', typical_duration_min: 45, position: 2 },
  { vertical_code: 'nails', name: 'Esmaltação em gel', short_description: 'Esmaltação de longa duração com cabine LED.', typical_duration_min: 60, position: 3 },

  { vertical_code: 'brows_lashes', name: 'Design de sobrancelhas', short_description: 'Mapeamento facial e alinhamento dos fios.', typical_duration_min: 30, position: 1 },
  { vertical_code: 'brows_lashes', name: 'Extensão de cílios fio a fio', short_description: 'Aplicação clássica para volume natural.', typical_duration_min: 90, position: 2 },
  { vertical_code: 'brows_lashes', name: 'Lash lifting', short_description: 'Curvatura e nutrição dos cílios naturais.', typical_duration_min: 60, position: 3 },

  { vertical_code: 'makeup', name: 'Maquiagem social', short_description: 'Produção completa para eventos e festas.', typical_duration_min: 60, position: 1 },
  { vertical_code: 'makeup', name: 'Maquiagem para noiva', short_description: 'Maquiagem de alta fixação para cerimônia.', typical_duration_min: 90, position: 2 },

  { vertical_code: 'waxing', name: 'Depilação perna inteira', short_description: 'Remoção de pelos com cera adequada à pele.', typical_duration_min: 40, position: 1 },
  { vertical_code: 'waxing', name: 'Depilação axilas', short_description: 'Remoção rápida e higienizada.', typical_duration_min: 15, position: 2 },

  { vertical_code: 'tanning', name: 'Bronzeamento natural ou a jato', short_description: 'Sessão uniforme com preparo de pele.', typical_duration_min: 45, position: 1 },

  { vertical_code: 'aesthetics', name: 'Limpeza de pele profunda', short_description: 'Higienização, extração e máscara calmante.', typical_duration_min: 60, position: 1 },
  { vertical_code: 'aesthetics', name: 'Drenagem linfática', short_description: 'Massagem corporal para redução de retenção.', typical_duration_min: 50, position: 2 },

  { vertical_code: 'micropigmentation', name: 'Micropigmentação de sobrancelhas', short_description: 'Técnica fio a fio ou shadow com avaliação prévia.', typical_duration_min: 120, position: 1 },
  { vertical_code: 'braiding', name: 'Box braids', short_description: 'Tranças completas com fibra sintética.', typical_duration_min: 240, position: 1 },
  { vertical_code: 'nail_bar', name: 'Alongamento em fibra', short_description: 'Construção e acabamento natural das unhas.', typical_duration_min: 120, position: 1 },

  // Cluster B — Saúde (sem preço sugerido, [D47])
  { vertical_code: 'dentistry', name: 'Avaliação odontológica', short_description: 'Exame clínico inicial e plano de tratamento.', typical_duration_min: 30, position: 1 },
  { vertical_code: 'dentistry', name: 'Profilaxia e limpeza dental', short_description: 'Remoção de placa bacteriana e polimento.', typical_duration_min: 45, position: 2 },

  { vertical_code: 'psychology', name: 'Sessão de psicoterapia', short_description: 'Atendimento clínico individual.', typical_duration_min: 50, position: 1 },
  { vertical_code: 'psychology', name: 'Primeira consulta de acolhimento', short_description: 'Entrevista inicial e definição de frequência.', typical_duration_min: 50, position: 2 },

  { vertical_code: 'nutrition', name: 'Consulta nutricional inicial', short_description: 'Anamnese alimentar, avaliação e plano individual.', typical_duration_min: 60, position: 1 },
  { vertical_code: 'nutrition', name: 'Retorno nutricional', short_description: 'Acompanhamento de evolução e ajustes no plano.', typical_duration_min: 30, position: 2 },

  { vertical_code: 'physiotherapy', name: 'Avaliação fisioterapêutica', short_description: 'Diagnóstico funcional e plano de reabilitação.', typical_duration_min: 60, position: 1 },
  { vertical_code: 'physiotherapy', name: 'Sessão de fisioterapia', short_description: 'Atendimento terapêutico individual.', typical_duration_min: 50, position: 2 },

  { vertical_code: 'speech_therapy', name: 'Sessão de fonoaudiologia', short_description: 'Avaliação ou atendimento fonoaudiológico individual.', typical_duration_min: 45, position: 1 },
  { vertical_code: 'podiatry', name: 'Podoprofilaxia completa', short_description: 'Corte técnico, higienização e hidratação dos pés.', typical_duration_min: 45, position: 1 },
  { vertical_code: 'chiropractic', name: 'Ajuste quiroprático', short_description: 'Avaliação postural e manipulação articular.', typical_duration_min: 40, position: 1 },
  { vertical_code: 'occupational_therapy', name: 'Sessão de terapia ocupacional', short_description: 'Atendimento clínico para autonomia funcional.', typical_duration_min: 50, position: 1 },
];

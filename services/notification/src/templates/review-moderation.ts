import type { ReviewModeration } from '../messages/messages.ts';

const HOLD: Readonly<Record<string, string>> = {
  offensive: 'porque o texto tem termos que podem ofender',
  personal_data: 'porque o texto parece ter dados pessoais, como telefone, e-mail, CPF ou endereço',
  health_terms: 'porque o texto parece ter dados de saúde',
  volume_spike: 'porque este estabelecimento recebeu avaliações demais no mesmo dia',
};

const DECISION: Readonly<Record<'consumer' | 'staff', Readonly<Record<string, string>>>> = {
  consumer: {
    publish: 'Sua avaliação foi liberada e segue para a publicação.',
    keep: 'Sua avaliação foi denunciada pelo estabelecimento, e decidimos mantê-la como está.',
    remove: 'Sua avaliação foi removida. Dentro do prazo de edição, você pode corrigir o texto e enviar de novo.',
  },
  staff: {
    publish: 'Uma avaliação que estava em análise foi liberada e segue para a publicação.',
    keep: 'A avaliação que você denunciou continua publicada.',
    remove: 'Uma avaliação foi removida da sua página e da média.',
  },
};

/** O que a moderação decidiu e por quê (spec 016, REQ-AVA-031 e 033). O motivo é o escrito por quem moderou, sem dado pessoal. */
export function moderationText(m: ReviewModeration, audience: 'consumer' | 'staff'): string {
  if ('hold_reason' in m) return `Sua avaliação está em análise antes de aparecer, ${HOLD[m.hold_reason] ?? 'pelos critérios de moderação'}. Você pode corrigir o texto ou esperar a decisão.`;
  return `${DECISION[audience][m.decision] ?? 'Decidimos sobre uma avaliação.'} Motivo: ${m.reason}`;
}

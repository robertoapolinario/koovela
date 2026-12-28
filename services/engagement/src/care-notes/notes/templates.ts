/**
 * Modelos iniciais versionados por vertical para anotações de atendimento (spec 020 US2, T018, D69).
 */
export interface CareNoteTemplateItem {
  readonly template_id: string;
  readonly vertical_code: 'beauty' | 'aesthetics' | 'health';
  readonly version: string;
  readonly title: string;
  readonly body_hint: string;
}

export const DEFAULT_CARE_NOTE_TEMPLATES: readonly CareNoteTemplateItem[] = [
  {
    template_id: 'tpl-beauty-v1',
    vertical_code: 'beauty',
    version: '1',
    title: 'Produtos e fórmula',
    body_hint: 'Produtos utilizados, mistura/fórmula, tempo de pausa e observações para o retorno.',
  },
  {
    template_id: 'tpl-aesthetics-v1',
    vertical_code: 'aesthetics',
    version: '1',
    title: 'Área e parâmetros',
    body_hint: 'Área tratada, equipamento, parâmetros aplicados, resposta da pele e cuidados pós.',
  },
  {
    template_id: 'tpl-health-v1',
    vertical_code: 'health',
    version: '1',
    title: 'Evolução e conduta',
    body_hint: 'Queixa/evolução do atendimento, conduta adotada e orientações de acompanhamento.',
  },
];

export function listTemplatesForVertical(isHealth: boolean): readonly CareNoteTemplateItem[] {
  if (isHealth) return DEFAULT_CARE_NOTE_TEMPLATES.filter((t) => t.vertical_code === 'health');
  return DEFAULT_CARE_NOTE_TEMPLATES;
}

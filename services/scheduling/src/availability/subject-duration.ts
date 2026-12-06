export interface SubjectDurationResolution {
  readonly durationMin: number;
  readonly durationRuleVersionId: string | null;
}

/** Porta de adaptação para regra de duração por atendido/pet (T060 / Spec 025). */
export interface SubjectDurationPort {
  resolveDuration(input: {
    readonly tenantId: string;
    readonly itemId: string;
    readonly subjectId: string;
    readonly baseDurationMin: number;
  }): Promise<SubjectDurationResolution>;
}

export function defaultSubjectDurationPort(): SubjectDurationPort {
  return {
    async resolveDuration(input) {
      // Enquanto a spec 025 (identidade de atendido/pet) e a regra por porte/pelagem
      // não existem no catálogo, preserva a duração base do serviço/profissional (sem versão).
      return {
        durationMin: input.baseDurationMin,
        durationRuleVersionId: null,
      };
    },
  };
}

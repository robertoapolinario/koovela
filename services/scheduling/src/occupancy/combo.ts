import {
  cellsForProtectedMs,
  computeComboWindowsMs,
  MINUTE_MS,
  outwardProtectedWindowMs,
} from '@koovela/domain-time-grid';
import type { ResolvedComboPlan, ResolvedServiceVersion } from '../clients/catalog.ts';

export interface PlannedStep {
  readonly stepIndex: number;
  readonly serviceId: string;
  readonly serviceVersionId: string;
  readonly professionalId: string;
  readonly resourceId: string | null;
  readonly shownStart: Date;
  readonly shownEnd: Date;
  readonly protectedStart: Date;
  readonly protectedEnd: Date;
  readonly cells: readonly Date[];
}

export interface PlannedOccupancy {
  readonly shownStart: Date;
  readonly shownEnd: Date;
  readonly protectedStart: Date;
  readonly protectedEnd: Date;
  readonly isCombo: boolean;
  readonly steps: readonly PlannedStep[];
}

export function planSingleServiceOccupancy(input: {
  readonly start: Date;
  readonly service: ResolvedServiceVersion;
  readonly durationMin: number;
  readonly professionalId: string;
  readonly resourceId: string | null;
}): PlannedOccupancy {
  const shownStartMs = input.start.getTime();
  const shownEndMs = shownStartMs + input.durationMin * MINUTE_MS;
  const prot = outwardProtectedWindowMs(
    shownStartMs,
    shownEndMs,
    input.service.prep_min,
    input.service.cleanup_min,
  );
  const shownStart = new Date(shownStartMs);
  const shownEnd = new Date(shownEndMs);
  const protectedStart = new Date(prot.startMs);
  const protectedEnd = new Date(prot.endMs);
  const cells = cellsForProtectedMs(prot.startMs, prot.endMs);

  return {
    shownStart,
    shownEnd,
    protectedStart,
    protectedEnd,
    isCombo: false,
    steps: [
      {
        stepIndex: 1,
        serviceId: input.service.service_id,
        serviceVersionId: input.service.service_version_id,
        professionalId: input.professionalId,
        resourceId: input.resourceId,
        shownStart,
        shownEnd,
        protectedStart,
        protectedEnd,
        cells,
      },
    ],
  };
}

/**
 * Planeja todas as etapas de um combo (T035; REQ-AGD-024):
 * preparo apenas antes da 1ª etapa e limpeza apenas após a última;
 * `same_for_all` na v1.0, aceitando `stepProfessionals` por etapa para `per_step` (030).
 */
export function planComboOccupancy(input: {
  readonly start: Date;
  readonly plan: ResolvedComboPlan;
  readonly primaryProfessionalId: string;
  readonly stepProfessionals?: readonly string[] | undefined;
  readonly resourceId: string | null;
}): PlannedOccupancy {
  const computed = computeComboWindowsMs(
    input.start.getTime(),
    input.plan.steps.map((s) => ({
      durationMin: s.duration_min,
      prepMin: s.prep_min,
      cleanupMin: s.cleanup_min,
    })),
    input.plan.gap_min,
  );

  const steps: PlannedStep[] = computed.steps.map((c, idx) => {
    const planStep = input.plan.steps[idx]!;
    const proId = input.stepProfessionals?.[idx] ?? input.primaryProfessionalId;
    return {
      stepIndex: c.stepIndex,
      serviceId: planStep.service_id,
      serviceVersionId: planStep.service_version_id,
      professionalId: proId,
      resourceId: input.resourceId,
      shownStart: new Date(c.shownStartMs),
      shownEnd: new Date(c.shownEndMs),
      protectedStart: new Date(c.protectedStartMs),
      protectedEnd: new Date(c.protectedEndMs),
      cells: c.cells,
    };
  });

  return {
    shownStart: new Date(computed.shownStartMs),
    shownEnd: new Date(computed.shownEndMs),
    protectedStart: new Date(computed.protectedStartMs),
    protectedEnd: new Date(computed.protectedEndMs),
    isCombo: true,
    steps,
  };
}

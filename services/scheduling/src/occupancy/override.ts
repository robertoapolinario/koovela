import { containsEpoch, type EpochInterval } from '@koovela/domain-time-grid';
import { AppError } from '@koovela/platform-errors';
import type { WorkforcePort } from '../clients/workforce.ts';
import { SlotTakenError } from '../http/problem.ts';

export interface StepWorkCheck {
  readonly professionalId: string;
  readonly protectedStart: Date;
  readonly protectedEnd: Date;
}

/**
 * Valida regras de expediente, folga e encaixe (T040; REQ-AGD-041/042/043):
 * 1. Folgas aprovadas ou bloqueios diretos no workforce NUNCA podem ser sobrepostos — nem mesmo com `override`.
 * 2. Sem `override`, todas as etapas devem caber integralmente nos intervalos de trabalho do profissional.
 * 3. Com `override`, exige motivo (>= 5 chars) e retorna `isOverride = true` para auditoria.
 */
export async function validateWorkAndTimeOff(
  workforce: WorkforcePort,
  input: {
    readonly tenantId: string;
    readonly branchId: string;
    readonly steps: readonly StepWorkCheck[];
    readonly override?: { readonly reason: string } | undefined;
  },
): Promise<{ readonly isOverride: boolean; readonly outsideHours: boolean }> {
  if (input.override && input.override.reason.trim().length < 5) {
    throw new AppError('scheduling.override_reason_required', 422);
  }

  let anyOutside = false;

  for (const st of input.steps) {
    const timeOff = await workforce.checkTimeOff({
      tenantId: input.tenantId,
      professionalId: st.professionalId,
      from: st.protectedStart,
      to: st.protectedEnd,
    });
    if (timeOff.has_conflict) {
      throw new SlotTakenError('scheduling.time_off_conflict', 409);
    }

    const wi = await workforce.getWorkIntervals({
      tenantId: input.tenantId,
      professionalId: st.professionalId,
      branchId: input.branchId,
      from: st.protectedStart,
      to: st.protectedEnd,
    });
    const intervals: EpochInterval[] = (wi?.intervals ?? []).map((x) => ({
      startMs: Date.parse(x.start),
      endMs: Date.parse(x.end),
    }));
    const req: EpochInterval = {
      startMs: st.protectedStart.getTime(),
      endMs: st.protectedEnd.getTime(),
    };
    const fits = intervals.some((i) => containsEpoch(i, req));
    if (!fits) {
      anyOutside = true;
      if (!input.override) {
        throw new SlotTakenError('scheduling.outside_work_hours', 409);
      }
    }
  }

  return {
    isOverride: Boolean(input.override),
    outsideHours: anyOutside,
  };
}

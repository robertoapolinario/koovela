import { binToUuid } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';

export interface SeriesMarkOfAppointment {
  readonly series_id: string;
  readonly sequence: number;
}

/**
 * Marca "série" nos afetados da 009 (spec 013, T020; REQ-SER-023): para cada agendamento que é ocorrência
 * materializada de uma série, devolve a série e a vez. Os campos são opcionais no contrato da 009
 * (aprovados pelo Roberto em 2026-12-17) e só aparecem nos agendamentos que são de série.
 */
export async function seriesMarksFor(
  tenant: Kysely<SchedulingTenantDb>,
  appointmentIds: readonly Buffer[],
): Promise<Map<string, SeriesMarkOfAppointment>> {
  const marks = new Map<string, SeriesMarkOfAppointment>();
  if (appointmentIds.length === 0) return marks;
  const rows = await tenant
    .selectFrom('scheduling_series_occurrence')
    .select(['appointment_id', 'series_id', 'sequence'])
    .where('appointment_id', 'in', [...appointmentIds])
    .execute();
  for (const r of rows) {
    if (r.appointment_id) marks.set(binToUuid(r.appointment_id), { series_id: binToUuid(r.series_id), sequence: Number(r.sequence) });
  }
  return marks;
}

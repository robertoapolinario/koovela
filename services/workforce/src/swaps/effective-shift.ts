import type { Kysely } from 'kysely';
import type { WorkforceTenantDb } from '../db.ts';
import { weekdayIsoOf } from '../tz.ts';

export interface LocalInterval {
  readonly start: string;
  readonly end: string;
}

type ScheduleRow = Pick<WorkforceTenantDb['workforce_schedule'], 'schedule_id' | 'professional_id' | 'valid_from' | 'valid_to'>;
type IntervalRow = WorkforceTenantDb['workforce_schedule_interval'];
type SwapRow = Pick<WorkforceTenantDb['workforce_shift_swap'], 'proposer_id' | 'peer_id' | 'date_a' | 'date_b'>;

const dateStr = (d: string | Date): string => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));
const key = (id: Buffer): string => id.toString('hex');

export interface BranchShifts {
  /** Turno local do colaborador na data, já com as trocas aprovadas. */
  shiftOn(professionalId: Buffer, dateIso: string): LocalInterval[];
  /** Última decisão entre as trocas lidas: entra na versão da escala. */
  readonly swapsVersion: number;
}

/**
 * Escala semanal da filial com as trocas de turno aprovadas por cima (spec 007, T043; REQ-EQP-033). Na data A
 * o colega faz o turno de quem propôs; na data B, quem propôs faz o do colega. Quem recebe mantém o turno que
 * já tinha no dia.
 */
export async function loadBranchShifts(
  tenant: Kysely<WorkforceTenantDb>,
  input: { readonly professionalId: Buffer; readonly branchId: Buffer; readonly fromDate: string; readonly toDate: string },
): Promise<BranchShifts> {
  const swaps = await tenant
    .selectFrom('workforce_shift_swap')
    .select(['proposer_id', 'peer_id', 'date_a', 'date_b', 'updated_at'])
    .where('branch_id', '=', input.branchId)
    .where('state', '=', 'approved')
    .where((eb) =>
      eb.or([
        eb.and([eb('date_a', '>=', input.fromDate as never), eb('date_a', '<=', input.toDate as never)]),
        eb.and([eb('date_b', '>=', input.fromDate as never), eb('date_b', '<=', input.toDate as never)]),
      ]),
    )
    .orderBy('updated_at')
    .orderBy('swap_id')
    .execute();
  const people = new Map([input.professionalId, ...swaps.flatMap((s) => [s.proposer_id, s.peer_id])].map((id) => [key(id), id]));
  const schedules = await tenant
    .selectFrom('workforce_schedule')
    .select(['schedule_id', 'professional_id', 'valid_from', 'valid_to'])
    .where('branch_id', '=', input.branchId)
    .where('professional_id', 'in', [...people.values()])
    .orderBy('valid_from', 'desc')
    .orderBy('schedule_id', 'desc')
    .execute();
  const intervals = schedules.length
    ? await tenant.selectFrom('workforce_schedule_interval').selectAll().where('schedule_id', 'in', schedules.map((s) => s.schedule_id)).execute()
    : [];
  return {
    shiftOn: (professionalId, dateIso) => effectiveShift({ professionalId, dateIso, schedules, intervals, swaps }),
    swapsVersion: swaps.reduce((max, s) => Math.max(max, new Date(s.updated_at).getTime()), 0),
  };
}

export function effectiveShift(input: {
  readonly professionalId: Buffer;
  readonly dateIso: string;
  readonly schedules: readonly ScheduleRow[];
  readonly intervals: readonly IntervalRow[];
  /** Na ordem em que foram aprovadas. */
  readonly swaps: readonly SwapRow[];
}): LocalInterval[] {
  const weekday = weekdayIsoOf(input.dateIso);
  const shifts = new Map<string, LocalInterval[]>();
  const shiftOf = (id: Buffer): LocalInterval[] => {
    const known = shifts.get(key(id));
    if (known) return known;
    const active = input.schedules.find(
      (s) => s.professional_id.equals(id) && dateStr(s.valid_from) <= input.dateIso && (s.valid_to === null || dateStr(s.valid_to) >= input.dateIso),
    );
    return active
      ? input.intervals
          .filter((i) => i.schedule_id.equals(active.schedule_id) && i.weekday === weekday)
          .map((i) => ({ start: String(i.start_local), end: String(i.end_local) }))
      : [];
  };
  for (const s of input.swaps) {
    const onA = dateStr(s.date_a) === input.dateIso;
    const onB = dateStr(s.date_b) === input.dateIso;
    if (!onA && !onB) continue;
    const proposer = shiftOf(s.proposer_id);
    const peer = shiftOf(s.peer_id);
    shifts.set(key(s.proposer_id), onA && onB ? peer : onA ? [] : [...proposer, ...peer]);
    shifts.set(key(s.peer_id), onA && onB ? proposer : onB ? [] : [...peer, ...proposer]);
  }
  return shiftOf(input.professionalId);
}

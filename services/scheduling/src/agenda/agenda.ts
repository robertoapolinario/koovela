import { addDaysIso, localDayRangeUtc } from '@koovela/domain-time-grid';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { AppointmentRow } from '../appointments/transition.ts';
import { buildStaffAppointmentView, resolveDisplayMeta, type StaffAppointmentView } from '../appointments/view.ts';
import { getSchedulingSettings } from '../availability/settings.ts';
import { loadActiveOccupancyWindows } from '../availability/free-time.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { reachesBranch, type Caller } from '../context.ts';
import type { NoteCrypto } from '../crypto.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';

export interface AgendaDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly projections: Kysely<SchedulingProjectionsDb>;
  readonly ports: SchedulingPorts;
  readonly noteCrypto: NoteCrypto;
  readonly now?: (() => Date) | undefined;
}

export interface TenantAgendaView {
  readonly branch_id: string;
  readonly view: 'day' | 'week';
  readonly date: string;
  readonly timezone: string;
  readonly professionals: readonly { readonly professional_id: string; readonly display_name: string }[];
  readonly appointments: StaffAppointmentView[];
  readonly free_starts: readonly { readonly professional_id: string; readonly start: string }[];
  readonly time_offs: readonly {
    readonly time_off_id: string;
    readonly professional_id: string;
    readonly starts_at: string;
    readonly ends_at: string;
    readonly kind: string;
    readonly state: string;
  }[];
}

export interface ProAgendaView {
  readonly professional_id: string;
  readonly synced_at: string;
  readonly items: StaffAppointmentView[];
}

function localDateIso(d: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

/**
 * Visão dia/semana da agenda do estabelecimento (P03/P04; T038; REQ-AGE-030/032):
 * lista agendamentos do escopo da filial, horários livres da grade base, folgas e notas decifradas só no escopo.
 */
export async function getTenantAgenda(
  deps: AgendaDeps,
  input: {
    readonly tenantId: string;
    readonly caller: Caller;
    readonly branchId: string;
    readonly view: 'day' | 'week';
    readonly dateIso: string;
    readonly professionalId?: string | undefined;
  },
): Promise<TenantAgendaView> {
  if (!reachesBranch(input.caller, input.branchId)) {
    throw new AppError('authz.forbidden', 403);
  }

  const summaries = await deps.ports.tenancy.getBusinessesSummary({ tenantId: input.tenantId });
  const business = summaries.find((b) => b.branches.some((br) => br.branch_id === input.branchId));
  const branch = business?.branches.find((b) => b.branch_id === input.branchId);
  if (!business || !branch) {
    throw new AppError('platform.not_found', 404);
  }

  const timezone = branch.timezone || 'America/Sao_Paulo';
  const days = input.view === 'week' ? 7 : 1;
  const firstRange = localDayRangeUtc(input.dateIso, timezone);
  const lastRange = localDayRangeUtc(addDaysIso(input.dateIso, days - 1), timezone);

  let q = deps.tenant
    .selectFrom('scheduling_appointment')
    .selectAll()
    .where('branch_id', '=', uuidToBin(input.branchId))
    .where('start_at', '>=', firstRange.start)
    .where('start_at', '<', lastRange.end)
    .where('state', '!=', 'EXPIRADO')
    .orderBy('start_at', 'asc');

  if (input.professionalId) {
    q = q.where('professional_id', '=', uuidToBin(input.professionalId));
  }

  const rows = (await q.execute()) as AppointmentRow[];
  const canViewBranchNote = reachesBranch(input.caller, input.branchId);
  const proMap = new Map<string, string>();
  const appointments: StaffAppointmentView[] = [];

  for (const r of rows) {
    const meta = await resolveDisplayMeta(
      { ports: deps.ports, projections: deps.projections },
      { tenantId: input.tenantId, row: r },
    );
    const view = await buildStaffAppointmentView(deps.tenant, r, meta, {
      canViewBranchNote,
      noteCrypto: deps.noteCrypto,
    });
    appointments.push(view);
    proMap.set(view.professional.professional_id, view.professional.display_name);
  }

  if (input.professionalId && !proMap.has(input.professionalId)) {
    proMap.set(input.professionalId, 'Profissional');
  }

  const proIds = [...proMap.keys()];
  const settings = await getSchedulingSettings(deps.tenant, business.business_id);
  const stepMs = settings.slot_grid_min * 60_000;
  const freeStarts: { professional_id: string; start: string }[] = [];
  const timeOffs: {
    time_off_id: string;
    professional_id: string;
    starts_at: string;
    ends_at: string;
    kind: string;
    state: string;
  }[] = [];

  if (proIds.length > 0) {
    const occupancies = await loadActiveOccupancyWindows(deps.tenant, proIds, firstRange.start, lastRange.end);
    for (const proId of proIds) {
      const [wi, to] = await Promise.all([
        deps.ports.workforce
          .getWorkIntervals({
            tenantId: input.tenantId,
            professionalId: proId,
            branchId: input.branchId,
            from: firstRange.start,
            to: lastRange.end,
          })
          .catch(() => null),
        deps.ports.workforce
          .checkTimeOff({
            tenantId: input.tenantId,
            professionalId: proId,
            from: firstRange.start,
            to: lastRange.end,
          })
          .catch(() => ({ has_conflict: false, items: [] })),
      ]);

      for (const item of to.items) {
        timeOffs.push({
          time_off_id: item.time_off_id,
          professional_id: proId,
          starts_at: item.starts_at,
          ends_at: item.ends_at,
          kind: item.kind,
          state: item.state,
        });
      }

      const busy = [
        ...occupancies.filter((o) => o.professionalId === proId),
        ...to.items.map((t) => ({ startMs: Date.parse(t.starts_at), endMs: Date.parse(t.ends_at) })),
      ];

      for (const iv of wi?.intervals ?? []) {
        const s = Date.parse(iv.start);
        const e = Date.parse(iv.end);
        for (let t = s; t + stepMs <= e; t += stepMs) {
          const overlaps = busy.some((b) => t < b.endMs && t + stepMs > b.startMs);
          if (!overlaps) {
            freeStarts.push({ professional_id: proId, start: new Date(t).toISOString() });
          }
        }
      }
    }
  }

  return {
    branch_id: input.branchId,
    view: input.view,
    date: input.dateIso,
    timezone,
    professionals: [...proMap.entries()].map(([professional_id, display_name]) => ({
      professional_id,
      display_name,
    })),
    appointments,
    free_starts: freeStarts,
    time_offs: timeOffs,
  };
}

/** Agenda enxuta do profissional autenticado (`K01`; T050; REQ-AGE-053): janela até 7 dias + `synced_at`. */
export async function getProAgenda(
  deps: AgendaDeps,
  input: {
    readonly tenantId: string;
    readonly caller: Caller;
    readonly days: number;
    readonly dateIso?: string | undefined;
  },
): Promise<ProAgendaView> {
  const now = deps.now?.() ?? new Date();
  const summaries = await deps.ports.tenancy.getBusinessesSummary({ tenantId: input.tenantId }).catch(() => []);
  const timezone = summaries[0]?.branches[0]?.timezone || 'America/Sao_Paulo';
  const startIso = input.dateIso ?? localDateIso(now, timezone);

  const firstRange = localDayRangeUtc(startIso, timezone);
  const lastRange = localDayRangeUtc(addDaysIso(startIso, Math.max(1, Math.min(7, input.days)) - 1), timezone);
  const professionalId = input.caller.accountId;

  const rows = (await deps.tenant
    .selectFrom('scheduling_appointment')
    .selectAll()
    .where('professional_id', '=', uuidToBin(professionalId))
    .where('start_at', '>=', firstRange.start)
    .where('start_at', '<', lastRange.end)
    .where('state', '!=', 'EXPIRADO')
    .orderBy('start_at', 'asc')
    .execute()) as AppointmentRow[];

  const items: StaffAppointmentView[] = [];
  for (const r of rows) {
    const branchId = binToUuid(r.branch_id);
    if (!reachesBranch(input.caller, branchId)) continue;
    const meta = await resolveDisplayMeta(
      { ports: deps.ports, projections: deps.projections },
      { tenantId: input.tenantId, row: r },
    );
    items.push(
      await buildStaffAppointmentView(deps.tenant, r, meta, {
        canViewBranchNote: true,
        noteCrypto: deps.noteCrypto,
      }),
    );
  }

  return {
    professional_id: professionalId,
    synced_at: now.toISOString(),
    items,
  };
}

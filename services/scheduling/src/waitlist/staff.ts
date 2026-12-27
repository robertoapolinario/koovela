import { localDateIsoOf } from '@koovela/domain-time-grid';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { AppointmentView } from '../appointments/view.ts';
import { resolveBranchContext } from '../availability/free-slots.ts';
import { computeStaffAvailability } from '../availability/staff.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { notFound, reachesBranch, type Caller } from '../context.ts';
import { createManualAppointment, type CreateManualDeps } from '../manual/manual.ts';
import { dayWindowOf, entryColumns, OPEN_STATES, removeFromIndex, resolveItem, type DayWindow, type WaitlistDeps } from './entry.ts';
import { slotMatches } from './match.ts';

/** Dia escolhido e os seis seguintes: "horários livres do dia e da semana" (REQ-FIL-020). */
export const STAFF_WAITLIST_DAYS = 7;
/** Entradas por tela, das mais antigas para as mais novas; o total vai à parte. */
export const STAFF_WAITLIST_LIMIT = 100;

export interface StaffWaitlistEntryView {
  readonly entry_id: string;
  readonly consumer_name: string;
  readonly consumer_phone: string | null;
  readonly item_kind: 'service' | 'combo';
  readonly item_id: string;
  readonly item_name: string;
  readonly professional_id: string | null;
  readonly professional_name: string | null;
  readonly period_from: string;
  readonly period_to: string;
  readonly day_window: DayWindow | null;
  readonly queued_at: string;
}

/** Horários livres de um profissional num dia que servem às mesmas entradas, por ordem de chegada. */
export interface WaitlistOpeningView {
  readonly date: string;
  readonly professional_id: string;
  readonly professional_name: string;
  readonly starts: readonly string[];
  readonly entry_ids: readonly string[];
}

/** `BranchWaitlist` do contrato waitlist-idle.openapi.yaml. */
export interface BranchWaitlistView {
  readonly timezone: string;
  readonly waiting_count: number;
  readonly entries: readonly StaffWaitlistEntryView[];
  readonly openings: readonly WaitlistOpeningView[];
}

type StaffDeps = Pick<WaitlistDeps, 'tenant' | 'ports' | 'now'> & Pick<CreateManualDeps, 'cache'>;

/** Fila da filial com os horários livres da semana e quem encaixa em cada um (T024; REQ-FIL-020). */
export async function listBranchWaitlist(deps: StaffDeps, c: Caller, input: { readonly branchId: string; readonly date?: string | undefined }): Promise<BranchWaitlistView> {
  const now = deps.now?.() ?? new Date();
  const ctx = reachesBranch(c, input.branchId) ? await resolveBranchContext(deps.ports, c.tenantId, input.branchId) : null;
  if (!ctx) throw notFound();
  const timezone = ctx.branch.timezone || 'America/Sao_Paulo';
  const today = localDateIsoOf(now, timezone);
  const from = input.date && input.date > today ? input.date : today;

  const open = deps.tenant
    .selectFrom('scheduling_waitlist_entry')
    .where('branch_id', '=', uuidToBin(input.branchId))
    .where('state', 'in', OPEN_STATES)
    .where('expires_at', '>', now);
  const [rows, total] = await Promise.all([
    open.select(entryColumns).orderBy('queued_at').orderBy('entry_id').limit(STAFF_WAITLIST_LIMIT).execute(),
    open.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow(),
  ]);
  if (rows.length === 0) return { timezone, waiting_count: 0, entries: [], openings: [] };

  const entries = rows.map((r) => ({
    id: binToUuid(r.entry_id),
    consumerId: binToUuid(r.consumer_id),
    itemKind: r.item_kind,
    itemId: binToUuid(r.item_id),
    professionalId: r.professional_id ? binToUuid(r.professional_id) : null,
    periodFrom: r.period_from,
    periodTo: r.period_to,
    dayWindow: dayWindowOf(r.day_window),
    queuedAt: new Date(r.queued_at).toISOString(),
  }));

  const items = new Map(entries.map((e) => [`${e.itemKind}:${e.itemId}`, { itemKind: e.itemKind, itemId: e.itemId }]));
  const itemNames = new Map<string, string>();
  const proNames = new Map<string, string>();
  /** Início e profissional livres → entradas que encaixam. */
  const slots = new Map<string, { readonly start: string; readonly professionalId: string; readonly entryIds: Set<string> }>();
  const people = consumerContacts(deps, entries.map((e) => e.consumerId));
  await Promise.all(
    [...items].map(async ([key, item]) => {
      const where = { tenantId: c.tenantId, branchId: input.branchId, ...item };
      const [resolved, eligible, availability] = await Promise.all([
        resolveItem(deps.ports, where, now).catch(() => null),
        deps.ports.workforce.listEligibleProfessionals(where).catch(() => []),
        // Serviço que saiu do catálogo continua na lista, sem horário para oferecer.
        computeStaffAvailability(deps, { ...where, fromDateIso: from, days: STAFF_WAITLIST_DAYS, includeOutsideHours: false }).catch((err: unknown) => {
          if (err instanceof AppError && err.status === 404) return null;
          throw err;
        }),
      ]);
      itemNames.set(key, resolved?.name ?? 'Serviço');
      for (const p of eligible) proNames.set(p.professional_id, p.display_name);
      const waiting = entries.filter((e) => e.itemKind === item.itemKind && e.itemId === item.itemId);
      for (const s of availability?.days.flatMap((d) => d.starts) ?? []) {
        const start = new Date(s.start);
        if (start <= now) continue;
        for (const professionalId of s.professional_ids) {
          for (const e of waiting) {
            if (!slotMatches(e, { start, professionalId }, timezone)) continue;
            const slotKey = `${s.start}|${professionalId}`;
            const slot = slots.get(slotKey) ?? { start: s.start, professionalId, entryIds: new Set<string>() };
            slot.entryIds.add(e.id);
            slots.set(slotKey, slot);
          }
        }
      }
    }),
  );

  const openings = new Map<string, WaitlistOpeningView & { readonly starts: string[] }>();
  for (const slot of [...slots.values()].sort((a, b) => a.start.localeCompare(b.start))) {
    const entryIds = entries.filter((e) => slot.entryIds.has(e.id)).map((e) => e.id);
    const date = localDateIsoOf(new Date(slot.start), timezone);
    const key = [date, slot.professionalId, ...entryIds].join('|');
    const same = openings.get(key);
    if (same) same.starts.push(slot.start);
    else openings.set(key, { date, professional_id: slot.professionalId, professional_name: proNames.get(slot.professionalId) ?? 'Profissional', starts: [slot.start], entry_ids: entryIds });
  }

  const contacts = await people;
  return {
    timezone,
    waiting_count: Number(total.n),
    entries: entries.map((e) => ({
      entry_id: e.id,
      consumer_name: contacts.get(e.consumerId)?.name ?? 'Cliente',
      consumer_phone: contacts.get(e.consumerId)?.phone ?? null,
      item_kind: e.itemKind,
      item_id: e.itemId,
      item_name: itemNames.get(`${e.itemKind}:${e.itemId}`) ?? 'Serviço',
      professional_id: e.professionalId,
      professional_name: e.professionalId ? (proNames.get(e.professionalId) ?? 'Profissional') : null,
      period_from: e.periodFrom,
      period_to: e.periodTo,
      day_window: e.dayWindow,
      queued_at: e.queuedAt,
    })),
    openings: [...openings.values()],
  };
}

/** Nome e celular de quem está na fila (US3, cenário 4), pela API interna da identidade, em lotes. */
async function consumerContacts(deps: { readonly ports: SchedulingPorts }, consumerIds: readonly string[]): Promise<Map<string, { readonly name: string; readonly phone: string }>> {
  const out = new Map<string, { name: string; phone: string }>();
  const ids = [...new Set(consumerIds)];
  for (let i = 0; i < ids.length; i += 10) {
    await Promise.all(
      ids.slice(i, i + 10).map(async (id) => {
        const contact = await deps.ports.identity?.getConsumerContact?.({ consumerId: id }).catch(() => null);
        if (contact) out.set(id, contact);
      }),
    );
  }
  return out;
}

export interface BookFromWaitlistInput {
  readonly entryId: string;
  readonly startIso: string;
  readonly professionalId?: string | undefined;
  readonly correlationId: string;
}

/**
 * Encaixe pela equipe (T024; REQ-FIL-021): agendamento manual da 009 com origem "fila de espera", na mesma transação
 * que encerra a entrada. O horário fica ocupado, então nenhuma oferta sai para ele.
 */
export async function bookFromWaitlist(deps: CreateManualDeps & Pick<WaitlistDeps, 'platform'>, c: Caller, input: BookFromWaitlistInput): Promise<AppointmentView> {
  const entryId = uuidToBin(input.entryId);
  const entry = await deps.tenant
    .selectFrom('scheduling_waitlist_entry')
    .select(entryColumns)
    .where('entry_id', '=', entryId)
    .where('state', 'in', OPEN_STATES)
    .where('expires_at', '>', deps.now?.() ?? new Date())
    .executeTakeFirst();
  if (!entry || !reachesBranch(c, binToUuid(entry.branch_id))) throw notFound();
  const consumerId = binToUuid(entry.consumer_id);
  const contact = (await consumerContacts(deps, [consumerId])).get(consumerId);

  const view = await createManualAppointment(deps, {
    tenantId: c.tenantId,
    caller: c,
    branchId: binToUuid(entry.branch_id),
    itemKind: entry.item_kind,
    itemId: binToUuid(entry.item_id),
    professionalId: input.professionalId ?? (entry.professional_id ? binToUuid(entry.professional_id) : null),
    startIso: input.startIso,
    consumerId,
    consumerName: contact?.name,
    waitlistEntryId: input.entryId,
    correlationId: input.correlationId,
  });
  // Um índice sem entrada aberta só é ignorado na lista do consumidor: falhar aqui não desfaz o encaixe.
  await removeFromIndex(deps.platform, [entryId]).catch(() => undefined);
  return view;
}

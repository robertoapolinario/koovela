import { FUTURE_APPOINTMENT_LIMIT } from '@koovela/domain-appointment-state';
import { addDaysIso, computeComboWindowsMs, localDateIsoOf } from '@koovela/domain-time-grid';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import { computeAvailability, resolveBranchContext } from '../availability/free-slots.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { enqueueSchedulingEvent, type SchedulingEventContext } from '../events.ts';
import { recordSlotOffer } from '../metrics.ts';
import { dayWindowOf, entryColumns, OPEN_STATES } from '../waitlist/entry.ts';
import { autoOfferEnabled } from '../waitlist/settings.ts';
import { planRound, type FreeSlot, type RoundCandidate } from './plan.ts';
import { quietUntil } from './quiet-hours.ts';
import { offerEventData, refreshEntries, settleOffers, type OfferRow } from './state.ts';

/** Entradas lidas por rodada, das mais antigas para as mais novas. */
const QUEUE_READ = 200;
/** A entrada vale no máximo 30 dias (REQ-FIL-002): vaga além disso não interessa a ninguém da fila. */
const HORIZON_DAYS = 31;
/** Trava curta da rodada: se o processo cair no meio, outro retoma depois disto. */
const LEASE_MS = 2 * 60_000;

export interface RoundsDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly ports: SchedulingPorts;
  readonly cache?: FreeTimeCache | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface FreedRange {
  readonly branchId: string;
  readonly professionalId: string;
  readonly from: Date;
  readonly to: Date;
}

/**
 * Anota um horário liberado para a próxima rodada. O mesmo horário avisado por dois eventos (T050) cai na mesma
 * anotação, e a rodada em curso segura a seguinte: nunca saem duas rodadas juntas.
 */
export async function recordOpening(trx: Transaction<SchedulingTenantDb>, freed: FreedRange, now: Date): Promise<boolean> {
  const from = new Date(Math.max(freed.from.getTime(), now.getTime()));
  const to = new Date(Math.min(freed.to.getTime(), now.getTime() + HORIZON_DAYS * 86_400_000));
  if (!(from < to)) return false;
  const branch = uuidToBin(freed.branchId);
  const professional = uuidToBin(freed.professionalId);
  const waiting = await trx.selectFrom('scheduling_waitlist_entry').select('entry_id').where('branch_id', '=', branch).where('state', 'in', OPEN_STATES).where('expires_at', '>', from).limit(1).executeTakeFirst();
  if (!waiting) return false;
  const same = await trx
    .selectFrom('scheduling_slot_opening')
    .select(['opening_id', 'free_from', 'free_to'])
    .where('professional_id', '=', professional)
    .where('branch_id', '=', branch)
    .where('free_from', '<', to)
    .where('free_to', '>', from)
    .orderBy('free_from')
    .limit(1)
    .executeTakeFirst();
  if (same) {
    const range = { free_from: new Date(Math.min(new Date(same.free_from).getTime(), from.getTime())), free_to: new Date(Math.max(new Date(same.free_to).getTime(), to.getTime())) };
    await trx.updateTable('scheduling_slot_opening').set({ ...range, next_run_at: now }).where('opening_id', '=', same.opening_id).execute();
  } else {
    await trx.insertInto('scheduling_slot_opening').values({ opening_id: uuidToBin(newId()), branch_id: branch, professional_id: professional, free_from: from, free_to: to, next_run_at: now }).execute();
  }
  return true;
}

/** Vence as ofertas fora do prazo; quem não respondeu continua na fila (REQ-FIL-012). */
export async function expireOffers(deps: Pick<RoundsDeps, 'tenant' | 'now'>, tenantId: string, limit = 200): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const due = await deps.tenant.selectFrom('scheduling_slot_offer').selectAll().where('state', '=', 'sent').where('expires_at', '<=', now).orderBy('expires_at').limit(limit).execute();
  if (due.length === 0) return 0;
  return deps.tenant.transaction().execute(async (trx) => {
    const n = await settleOffers(trx, due, 'expired', now, systemCtx(tenantId));
    await refreshEntries(trx, due.map((o) => o.entry_id), now);
    return n;
  });
}

const systemCtx = (tenantId: string): SchedulingEventContext => ({ tenantId, actorType: 'system', actorId: 'system:waitlist', correlationId: newId() });

/** Faz as rodadas que já podem sair no tenant. Devolve quantas pessoas foram avisadas. */
export async function runDueRounds(deps: RoundsDeps, tenantId: string): Promise<number> {
  await expireOffers(deps, tenantId);
  const now = deps.now?.() ?? new Date();
  const branches = await deps.tenant.selectFrom('scheduling_slot_opening').select('branch_id').distinct().where('next_run_at', '<=', now).limit(50).execute();
  let invited = 0;
  for (const b of branches) invited += await runBranchRound(deps, tenantId, b.branch_id, now);
  return invited;
}

export type Opening = { readonly opening_id: Buffer; readonly professionalId: string; readonly from: Date; readonly to: Date };

/** Uma rodada com todas as vagas prontas da filial, para a pessoa receber um aviso só com até três horários. */
async function runBranchRound(deps: RoundsDeps, tenantId: string, branch: Buffer, now: Date): Promise<number> {
  const lease = new Date(now.getTime() + LEASE_MS);
  const openings: Opening[] = [];
  for (const o of await deps.tenant.selectFrom('scheduling_slot_opening').selectAll().where('branch_id', '=', branch).where('next_run_at', '<=', now).orderBy('free_from').limit(50).execute()) {
    const mine = await deps.tenant.updateTable('scheduling_slot_opening').set({ next_run_at: lease }).where('opening_id', '=', o.opening_id).where('next_run_at', '=', o.next_run_at).executeTakeFirst();
    if (mine.numUpdatedRows > 0n) openings.push({ opening_id: o.opening_id, professionalId: binToUuid(o.professional_id), from: new Date(o.free_from), to: new Date(o.free_to) });
  }
  if (openings.length === 0) return 0;

  const branchId = binToUuid(branch);
  const ctx = await resolveBranchContext(deps.ports, tenantId, branchId);
  // Oferta automática desligada (REQ-FIL-016) ou filial que sumiu: a vaga fica só para o encaixe da recepção.
  const allowed = ctx !== null && (await autoOfferEnabled(deps.tenant, ctx.business.business_id));
  const timeZone = ctx?.branch.timezone || 'America/Sao_Paulo';
  const quietEnd = quietUntil(now, timeZone);
  const live = await liveOffers(deps.tenant, openings.map((o) => o.professionalId), now);
  const candidates = allowed ? await candidatesFor(deps, tenantId, { branchId, businessId: ctx.business.business_id, slug: ctx.business.slug, timeZone }, openings, now) : [];
  const plan = planRound({ now, timeZone, quietEnd, live: live.map(slotOf), candidates });

  return deps.tenant.transaction().execute(async (trx) => {
    const sent = new Map<string, OfferRow[]>();
    for (const offer of plan.offers) {
      const candidate = candidates.find((c) => c.entryId === offer.entryId)!;
      const rows = await insertGroup(trx, offer, { businessId: ctx!.business.business_id, branchId, itemKind: candidate.itemKind, itemId: candidate.itemId }, now);
      if (rows.length === 0) continue;
      sent.set(offer.entryId, rows);
      for (const row of rows) await enqueueSchedulingEvent(trx, 'scheduling.slot_offer.sent.v1', offerEventData(row, rows), systemCtx(tenantId));
    }
    const open = [...live.map((o) => ({ ...slotOf(o), expiresAt: new Date(o.expires_at) })), ...[...sent.values()].flat().map((o) => ({ ...slotOf(o), expiresAt: new Date(o.expires_at) }))];
    await refreshEntries(trx, [...sent.keys()].map(uuidToBin), now);

    for (const o of openings) {
      const mine = open.filter((x) => x.professionalId === o.professionalId && x.start < o.to && x.end > o.from).map((x) => x.expiresAt.getTime());
      if (plan.waitsForQuietEnd && quietEnd) mine.push(quietEnd.getTime());
      const row = trx.updateTable('scheduling_slot_opening').where('opening_id', '=', o.opening_id).where('next_run_at', '=', lease);
      // Sem oferta no prazo nem espera, a fila acabou para este horário. Um evento novo durante a rodada mudou
      // `next_run_at`, e aí a anotação fica para a rodada seguinte.
      if (mine.length > 0) await row.set({ next_run_at: new Date(Math.min(...mine)) }).execute();
      else await trx.deleteFrom('scheduling_slot_opening').where('opening_id', '=', o.opening_id).where('next_run_at', '=', lease).execute();
    }
    return sent.size;
  });
}

export const slotOf = (o: OfferRow): FreeSlot => ({ professionalId: binToUuid(o.professional_id), start: new Date(o.start_at), end: new Date(o.end_at) });

/** Ofertas ainda no prazo destes profissionais, da fila e de horário ocioso. */
export async function liveOffers(db: Kysely<SchedulingTenantDb>, professionalIds: readonly string[], now: Date): Promise<OfferRow[]> {
  return db
    .selectFrom('scheduling_slot_offer')
    .selectAll()
    .where('state', '=', 'sent')
    .where('expires_at', '>', now)
    .where('professional_id', 'in', [...new Set(professionalIds)].map(uuidToBin))
    .execute();
}

async function insertGroup(
  trx: Transaction<SchedulingTenantDb>,
  offer: { readonly entryId: string; readonly consumerId: string; readonly expiresAt: Date; readonly options: readonly FreeSlot[] },
  where: { readonly businessId: string; readonly branchId: string; readonly itemKind: 'service' | 'combo'; readonly itemId: string },
  now: Date,
): Promise<OfferRow[]> {
  // Quem saiu da fila enquanto a rodada era montada não recebe.
  const entry = await trx.selectFrom('scheduling_waitlist_entry').select('entry_id').where('entry_id', '=', uuidToBin(offer.entryId)).where('state', 'in', OPEN_STATES).forUpdate().executeTakeFirst();
  if (!entry) return [];
  const group = uuidToBin(newId());
  const rows: OfferRow[] = [];
  for (const slot of offer.options) {
    const row = await insertOffer(trx, {
      offer_id: uuidToBin(newId()),
      offer_group_id: group,
      kind: 'waitlist',
      business_id: uuidToBin(where.businessId),
      branch_id: uuidToBin(where.branchId),
      professional_id: uuidToBin(slot.professionalId),
      start_at: slot.start,
      end_at: slot.end,
      item_kind: where.itemKind,
      item_id: uuidToBin(where.itemId),
      consumer_id: uuidToBin(offer.consumerId),
      entry_id: entry.entry_id,
      sent_at: now,
      expires_at: offer.expiresAt,
      discount_bps: null,
      price_cents: null,
    });
    if (row) rows.push(row);
  }
  return rows;
}

/** Grava a oferta na rodada seguinte daquele horário. Nulo se a pessoa já recebeu este horário antes (REQ-FIL-061). */
export async function insertOffer(trx: Transaction<SchedulingTenantDb>, offer: Omit<OfferRow, 'round' | 'state' | 'updated_at'>): Promise<OfferRow | null> {
  const last = await trx
    .selectFrom('scheduling_slot_offer')
    .select((eb) => eb.fn.max('round').as('round'))
    .where('branch_id', '=', offer.branch_id)
    .where('professional_id', '=', offer.professional_id)
    .where('start_at', '=', offer.start_at)
    .where('sent_at', '<', offer.sent_at)
    .executeTakeFirst();
  const row: OfferRow = { ...offer, round: Number(last?.round ?? 0) + 1, state: 'sent', updated_at: offer.sent_at };
  const r = await trx.insertInto('scheduling_slot_offer').ignore().values(row).executeTakeFirst();
  if (Number(r.numInsertedOrUpdatedRows ?? 0n) === 0) return null;
  recordSlotOffer(row.kind, row.round, 'sent');
  return row;
}

export interface Candidate extends RoundCandidate {
  readonly itemKind: 'service' | 'combo';
  readonly itemId: string;
}

/** Quem está na fila da filial e pode receber alguma destas vagas, por ordem de chegada. */
export async function candidatesFor(
  deps: Omit<RoundsDeps, 'now'>,
  tenantId: string,
  where: { readonly branchId: string; readonly businessId: string; readonly slug?: string | undefined; readonly timeZone: string },
  openings: readonly Opening[],
  now: Date,
): Promise<Candidate[]> {
  const db = deps.tenant;
  const first = localDateIsoOf(new Date(Math.min(...openings.map((o) => o.from.getTime()))), where.timeZone);
  const last = localDateIsoOf(new Date(Math.max(...openings.map((o) => o.to.getTime()))), where.timeZone);
  const rows = await db
    .selectFrom('scheduling_waitlist_entry')
    .select(entryColumns)
    .where('branch_id', '=', uuidToBin(where.branchId))
    .where('state', 'in', OPEN_STATES)
    .where('expires_at', '>', now)
    .where('period_from', '<=', last)
    .where('period_to', '>=', first)
    .orderBy('queued_at')
    .orderBy('entry_id')
    .limit(QUEUE_READ)
    .execute();
  if (rows.length === 0) return [];

  const consumers = rows.map((r) => r.consumer_id);
  const business = uuidToBin(where.businessId);
  const professionals = [...new Set(openings.map((o) => o.professionalId))].map(uuidToBin);
  // Uma consulta por vez: o `workers` divide poucas conexões entre todas as tarefas.
  const atLimit = await db.selectFrom('scheduling_consumer_future_counter').select('consumer_id').where('business_id', '=', business).where('consumer_id', 'in', consumers).where('future_count', '>=', FUTURE_APPOINTMENT_LIMIT).execute();
  // Quem já aceitou uma vaga e está concluindo a reserva não recebe outra.
  const booking = await db.selectFrom('scheduling_appointment').select('consumer_id').where('business_id', '=', business).where('consumer_id', 'in', consumers).where('origin', 'in', ['waitlist', 'idle_offer']).where('state', 'in', ['RASCUNHO', 'PENDENTE_PAGAMENTO']).execute();
  // Quem cancelou ou remarcou não recebe a oferta do próprio horário (REQ-FIL-015).
  const cancelled = await db
    .selectFrom('scheduling_appointment')
    .select(['consumer_id', 'professional_id', 'start_at', 'end_at'])
    .where('branch_id', '=', uuidToBin(where.branchId))
    .where('consumer_id', 'in', consumers)
    .where('professional_id', 'in', professionals)
    .where('state', 'in', ['CANCELADO_USUARIO', 'REAGENDADO'])
    .where('end_at', '>', now)
    .execute();
  const offered = await db
    .selectFrom('scheduling_slot_offer')
    .select(['consumer_id', 'professional_id', 'start_at'])
    .where('branch_id', '=', uuidToBin(where.branchId))
    .where('consumer_id', 'in', consumers)
    .where('professional_id', 'in', professionals)
    .where('start_at', '>', now)
    .execute();
  const hex = (b: Buffer) => b.toString('hex');
  const out = new Set([...atLimit, ...booking].map((r) => hex(r.consumer_id)));
  const received = new Set(offered.map((o) => `${hex(o.consumer_id)}|${binToUuid(o.professional_id)}|${new Date(o.start_at).getTime()}`));

  const uses = (professionalId: string, from: number, to: number) => openings.some((o) => o.professionalId === professionalId && from < o.to.getTime() && to > o.from.getTime());
  const slotsByItem = new Map<string, FreeSlot[]>();
  const candidates: Candidate[] = [];
  for (const r of rows) {
    if (out.has(hex(r.consumer_id))) continue;
    const itemId = binToUuid(r.item_id);
    const key = `${r.item_kind}:${itemId}`;
    const slots = slotsByItem.get(key) ?? (await freeSlotsIn(deps, { tenantId, ...where, itemKind: r.item_kind, itemId, first, last }, uses, now));
    slotsByItem.set(key, slots);
    const own = cancelled.filter((c) => c.consumer_id.equals(r.consumer_id));
    candidates.push({
      entryId: binToUuid(r.entry_id),
      consumerId: binToUuid(r.consumer_id),
      itemKind: r.item_kind,
      itemId,
      professionalId: r.professional_id ? binToUuid(r.professional_id) : null,
      periodFrom: r.period_from,
      periodTo: r.period_to,
      dayWindow: dayWindowOf(r.day_window),
      slots,
      refuses: (s) =>
        received.has(`${hex(r.consumer_id)}|${s.professionalId}|${s.start.getTime()}`) ||
        own.some((c) => binToUuid(c.professional_id) === s.professionalId && new Date(c.start_at) < s.end && new Date(c.end_at) > s.start),
    });
  }
  return candidates;
}

/**
 * Inícios em que o serviço cabe inteiro e que usam o tempo liberado (REQ-FIL-011). É a mesma conta que o consumidor
 * vê ao agendar: respeita antecedência mínima, horizonte, filial pausada e tenant fora do ar.
 */
export async function freeSlotsIn(
  deps: Omit<RoundsDeps, 'now'>,
  q: { readonly tenantId: string; readonly branchId: string; readonly slug?: string | undefined; readonly itemKind: 'service' | 'combo'; readonly itemId: string; readonly first: string; readonly last: string },
  /** Profissional e tempo protegido (com preparo e limpeza) do início. */
  uses: (professionalId: string, from: number, to: number) => boolean,
  now: Date,
): Promise<FreeSlot[]> {
  const item = { tenantId: q.tenantId, branchId: q.branchId, itemKind: q.itemKind, itemId: q.itemId };
  let days = 1;
  while (addDaysIso(q.first, days - 1) < q.last && days < HORIZON_DAYS + 1) days += 1;
  const [availability, eligible, durations] = await Promise.all([
    computeAvailability(deps, { ...item, slug: q.slug, fromDateIso: q.first, days, mode: 'consumer' }).catch((err: unknown) => {
      if (err instanceof AppError && err.status === 404) return null;
      throw err;
    }),
    deps.ports.workforce.listEligibleProfessionals(item),
    itemDurations(deps.ports, item, now),
  ]);
  if (!availability || !durations) return [];
  const durationOf = new Map(eligible.map((p) => [p.professional_id, q.itemKind === 'service' ? (p.duration_min ?? durations.shown) : durations.shown]));
  const out: FreeSlot[] = [];
  for (const s of availability.days.flatMap((d) => d.starts)) {
    const start = new Date(s.start);
    for (const professionalId of s.professional_ids) {
      const end = new Date(start.getTime() + (durationOf.get(professionalId) ?? durations.shown) * 60_000);
      const from = start.getTime() - durations.before * 60_000;
      const to = end.getTime() + durations.after * 60_000;
      if (uses(professionalId, from, to)) out.push({ professionalId, start, end });
    }
  }
  return out;
}

async function itemDurations(
  ports: SchedulingPorts,
  item: { readonly tenantId: string; readonly branchId: string; readonly itemKind: 'service' | 'combo'; readonly itemId: string },
  at: Date,
): Promise<{ readonly shown: number; readonly before: number; readonly after: number } | null> {
  const where = { tenantId: item.tenantId, branchId: item.branchId, at };
  if (item.itemKind === 'service') {
    const s = await ports.catalog.getServiceVersionAt({ ...where, serviceId: item.itemId });
    return s && { shown: s.duration_min, before: s.prep_min, after: s.cleanup_min };
  }
  const plan = await ports.catalog.getComboPlan({ ...where, comboId: item.itemId });
  if (!plan || plan.steps.length === 0) return null;
  const w = computeComboWindowsMs(0, plan.steps.map((s) => ({ durationMin: s.duration_min, prepMin: s.prep_min, cleanupMin: s.cleanup_min })), plan.gap_min);
  return { shown: w.shownEndMs / 60_000, before: -w.protectedStartMs / 60_000, after: (w.protectedEndMs - w.shownEndMs) / 60_000 };
}

import { FUTURE_APPOINTMENT_LIMIT } from '@koovela/domain-appointment-state';
import { localDateIsoOf } from '@koovela/domain-time-grid';
import type { OfferChannel } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { freezeAppointmentVersions } from '../appointments/freeze.ts';
import { packageSessionOf } from '../appointments/package-sessions.ts';
import { parseFrozen } from '../appointments/transition.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { BusinessSummaryView } from '../clients/tenancy.ts';
import type { SchedulingGlobalDb, SchedulingTenantDb } from '../db.ts';
import { enqueueSchedulingEvent, listAllTenantIdsFromSchemata } from '../events.ts';
import { overlaps, type FreeSlot } from '../offers/plan.ts';
import { quietUntil } from '../offers/quiet-hours.ts';
import { candidatesFor, freeSlotsIn, insertOffer, liveOffers, recordOpening, slotOf, type Opening } from '../offers/rounds.ts';
import { offerEventData } from '../offers/state.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { OPEN_STATES } from '../waitlist/entry.ts';
import { slotMatches } from '../waitlist/match.ts';
import { autoOfferEnabled } from '../waitlist/settings.ts';
import { optinConsent, type OfferConsent } from './consent.ts';
import { currentIdleLimits, type IdleLimits } from './limits.ts';
import { planIdleOffers, ruleAllows, type IdleCandidate } from './plan.ts';
import { discountedCents } from './pricing.ts';
import { ruleOf, withinLimits, type IdleRule } from './rule.ts';

const DAY = 86_400_000;
/** Pessoas examinadas por filial em cada varredura. */
const PEOPLE_READ = 500;

export interface IdleScanDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly ports: SchedulingPorts;
  readonly cache?: FreeTimeCache | undefined;
  /** Fila liberada no tenant: só aí ela tem prioridade sobre o horário (REQ-FIL-032). */
  readonly waitlistOn: boolean;
  readonly consent?: OfferConsent | undefined;
  readonly now?: (() => Date) | undefined;
}

type Branch = BusinessSummaryView['branches'][number];
interface Scan {
  readonly tenantId: string;
  readonly business: BusinessSummaryView;
  readonly branch: Branch;
  readonly timeZone: string;
  readonly rule: IdleRule;
  readonly consent: ReadonlyMap<string, readonly OfferChannel[]>;
  readonly now: Date;
}

/** Procura horários ociosos dos negócios com a regra ligada (T029). Devolve quantas pessoas receberam oferta. */
export async function scanTenant(deps: IdleScanDeps, tenantId: string, limits: IdleLimits): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const rows = await deps.tenant
    .selectFrom('scheduling_idle_rule_version as r')
    .selectAll()
    .where('r.number', '=', (eb) => eb.selectFrom('scheduling_idle_rule_version as n').select((x) => x.fn.max('n.number').as('number')).whereRef('n.business_id', '=', 'r.business_id'))
    .execute();
  const enabled = new Map(rows.map((r) => [binToUuid(r.business_id), withinLimits(ruleOf(r), limits)] as const).filter(([, r]) => r.enabled && r.discount_bps > 0 && r.lead_max_hours > r.lead_min_hours));
  if (enabled.size === 0 || (await deps.ports.tenancy.getTenantState({ tenantId })) !== 'active') return 0;

  let sent = 0;
  for (const business of await deps.ports.tenancy.getBusinessesSummary({ tenantId })) {
    const rule = enabled.get(business.business_id);
    // Saúde não tem horário ocioso com desconto, mesmo que a regra tenha sido gravada antes da mudança de vertical (PEN-06).
    if (!rule || business.health_restrictions || business.state === 'unpublished') continue;
    const consent = await (deps.consent ?? optinConsent).channelsByConsumer(deps.tenant, business.business_id);
    if (consent.size === 0) continue;
    for (const branch of business.branches) {
      const timeZone = branch.timezone || 'America/Sao_Paulo';
      // Oferta com desconto nunca sai no silêncio (REQ-FIL-035): a varredura seguinte ao fim dele a manda.
      if (branch.state === 'paused' || branch.state === 'closed' || quietUntil(now, timeZone)) continue;
      sent += await scanBranch(deps, { tenantId, business, branch, timeZone, rule, consent, now });
    }
  }
  return sent;
}

async function scanBranch(deps: IdleScanDeps, s: Scan): Promise<number> {
  const candidates = await idleCandidates(deps.tenant, s);
  if (candidates.length === 0) return 0;

  const [from, to] = [s.rule.lead_min_hours, s.rule.lead_max_hours].map((h) => localDateIsoOf(new Date(s.now.getTime() + h * 3_600_000), s.timeZone)) as [string, string];
  const slotsByItem = new Map<string, FreeSlot[]>();
  for (const c of candidates) {
    const key = `${c.itemKind}:${c.itemId}`;
    if (slotsByItem.has(key)) continue;
    const free = await freeSlotsIn(deps, { tenantId: s.tenantId, branchId: s.branch.branch_id, slug: s.business.slug, itemKind: c.itemKind, itemId: c.itemId, first: from, last: to }, () => true, s.now);
    slotsByItem.set(key, free.filter((slot) => ruleAllows(s.rule, slot, s.now, s.timeZone)));
  }
  const all = [...slotsByItem.values()].flat();
  if (all.length === 0) return 0;

  const reserved = deps.waitlistOn ? await reservedForQueue(deps, s, all) : [];
  const live = (await liveOffers(deps.tenant, all.map((x) => x.professionalId), s.now)).map(slotOf);
  const plan = planIdleOffers({ now: s.now, candidates, slotsOf: (c) => slotsByItem.get(`${c.itemKind}:${c.itemId}`) ?? [], live: [...live, ...reserved] });

  let sent = 0;
  for (const offer of plan) {
    const { candidate: c, slot } = offer;
    const price = await priceOf(deps.ports, s, c, slot);
    if (price === null) continue;
    const row = await deps.tenant.transaction().execute(async (trx) => {
      const inserted = await insertOffer(trx, {
        offer_id: uuidToBin(newId()),
        offer_group_id: uuidToBin(newId()),
        kind: 'idle',
        business_id: uuidToBin(s.business.business_id),
        branch_id: uuidToBin(s.branch.branch_id),
        professional_id: uuidToBin(slot.professionalId),
        start_at: slot.start,
        end_at: slot.end,
        item_kind: c.itemKind,
        item_id: uuidToBin(c.itemId),
        consumer_id: uuidToBin(c.consumerId),
        entry_id: null,
        sent_at: s.now,
        expires_at: offer.expiresAt,
        discount_bps: s.rule.discount_bps,
        price_cents: discountedCents(price, s.rule.discount_bps),
      });
      if (!inserted) return null;
      const data = { ...offerEventData(inserted, [inserted]), price_cents: s.business.price_display === 'public' ? Number(inserted.price_cents) : null, channels: s.consent.get(c.consumerId) ?? [] };
      await enqueueSchedulingEvent(trx, 'scheduling.slot_offer.sent.v1', data, { tenantId: s.tenantId, actorType: 'system', actorId: 'system:idle', correlationId: newId() });
      return inserted;
    });
    if (row) sent += 1;
  }
  return sent;
}

/**
 * Preço cheio do item naquele horário, como o agendamento vai congelar. Nulo quando não há o que prometer: item sem
 * preço, com preço "a partir de" ou que saiu do ar.
 */
async function priceOf(ports: SchedulingPorts, s: Scan, c: IdleCandidate, slot: FreeSlot): Promise<bigint | null> {
  const frozen = await freezeAppointmentVersions(ports, {
    tenantId: s.tenantId,
    businessId: s.business.business_id,
    branchId: s.branch.branch_id,
    itemKind: c.itemKind,
    itemId: c.itemId,
    professionalId: slot.professionalId,
    at: slot.start,
    requirePublicVisibility: true,
  }).catch((err: unknown) => {
    if (err instanceof AppError && err.status < 500) return null;
    throw err;
  });
  return frozen && frozen.priceKind === 'fixed' && frozen.priceSnapshotCents > 0n ? frozen.priceSnapshotCents : null;
}

/**
 * Horários que alguém da fila ainda pode querer: a fila recebe primeiro, pela rodada da história 2 (REQ-FIL-032).
 * Quando ela acaba, porque todos já receberam ou nenhum serve, o horário fica livre para a oferta com desconto.
 */
async function reservedForQueue(deps: IdleScanDeps, s: Scan, slots: readonly FreeSlot[]): Promise<FreeSlot[]> {
  const openings: Opening[] = slots.map((x) => ({ opening_id: Buffer.alloc(16), professionalId: x.professionalId, from: x.start, to: x.end }));
  const where = { branchId: s.branch.branch_id, businessId: s.business.business_id, slug: s.business.slug, timeZone: s.timeZone };
  const queue = await candidatesFor(deps, s.tenantId, where, openings, s.now);
  const wanted = queue.flatMap((c) => c.slots.filter((x) => slotMatches(c, x, s.timeZone) && !c.refuses(x)));
  const reserved = slots.filter((x) => wanted.some((w) => overlaps(w, x)));
  if (reserved.length > 0 && (await autoOfferEnabled(deps.tenant, s.business.business_id))) {
    await deps.tenant.transaction().execute(async (trx) => {
      for (const x of reserved) await recordOpening(trx, { branchId: s.branch.branch_id, professionalId: x.professionalId, from: x.start, to: x.end }, s.now);
    });
  }
  return reserved;
}

/** Quem deu consentimento e foi atendido na filial no prazo da regra, ou espera na fila dela (REQ-FIL-031, 035 e 040). */
async function idleCandidates(db: Kysely<SchedulingTenantDb>, s: Scan): Promise<IdleCandidate[]> {
  const people = [...s.consent].filter(([, channels]) => channels.length > 0).map(([id]) => uuidToBin(id));
  if (people.length === 0) return [];
  const branch = uuidToBin(s.branch.branch_id);
  const business = uuidToBin(s.business.business_id);
  const hex = (b: Buffer) => b.toString('hex');
  const eligibleItem = (id: Buffer) => s.rule.service_ids.length === 0 || s.rule.service_ids.includes(binToUuid(id));

  // Uma consulta por vez: o `workers` divide poucas conexões entre todas as tarefas.
  const visits = await db
    .selectFrom('scheduling_appointment')
    .select(['consumer_id', 'item_kind', 'item_id', 'start_at', 'frozen'])
    .where('branch_id', '=', branch)
    .where('consumer_id', 'in', people)
    .where('state', '=', 'CONCLUIDO')
    .where('start_at', '>=', new Date(s.now.getTime() - s.rule.eligible_since_days * DAY))
    .where('start_at', '<=', s.now)
    .orderBy('start_at', 'desc')
    .limit(PEOPLE_READ * 4)
    .execute();
  const waiting = await db
    .selectFrom('scheduling_waitlist_entry')
    .select(['consumer_id', 'item_kind', 'item_id'])
    .where('branch_id', '=', branch)
    .where('consumer_id', 'in', people)
    .where('state', 'in', OPEN_STATES)
    .where('expires_at', '>', s.now)
    .orderBy('queued_at')
    .limit(PEOPLE_READ)
    .execute();

  const wish = new Map<string, { readonly id: Buffer; readonly itemKind: 'service' | 'combo'; readonly itemId: Buffer; readonly visitedAt: Date | null; readonly byPackage: boolean }>();
  for (const v of visits) {
    if (!wish.has(hex(v.consumer_id)) && eligibleItem(v.item_id)) {
      wish.set(hex(v.consumer_id), { id: v.consumer_id, itemKind: v.item_kind, itemId: v.item_id, visitedAt: new Date(v.start_at), byPackage: packageSessionOf(parseFrozen(v.frozen) as never) !== null });
    }
  }
  for (const w of waiting) {
    if (!wish.has(hex(w.consumer_id)) && eligibleItem(w.item_id)) wish.set(hex(w.consumer_id), { id: w.consumer_id, itemKind: w.item_kind, itemId: w.item_id, visitedAt: null, byPackage: false });
  }
  // Quem usa sessões de um pacote para este serviço já pagou por elas: não recebe oferta com desconto (REQ-FIL-035).
  const wishes = [...wish.values()].filter((w) => !w.byPackage).slice(0, PEOPLE_READ);
  if (wishes.length === 0) return [];
  const ids = wishes.map((w) => w.id);

  const atLimit = await db.selectFrom('scheduling_consumer_future_counter').select('consumer_id').where('business_id', '=', business).where('consumer_id', 'in', ids).where('future_count', '>=', FUTURE_APPOINTMENT_LIMIT).execute();
  const appointments = await db
    .selectFrom('scheduling_appointment')
    .select(['consumer_id', 'professional_id', 'start_at', 'end_at', 'state', 'origin'])
    .where('business_id', '=', business)
    .where('consumer_id', 'in', ids)
    .where('state', 'in', ['RASCUNHO', 'PENDENTE_PAGAMENTO', 'CONFIRMADO', 'CANCELADO_USUARIO', 'REAGENDADO'])
    .where('end_at', '>', s.now)
    .execute();
  const offers = await db.selectFrom('scheduling_slot_offer').select(['consumer_id', 'professional_id', 'branch_id', 'kind', 'start_at', 'sent_at', 'state', 'expires_at']).where('business_id', '=', business).where('consumer_id', 'in', ids).execute();

  const out = new Set(atLimit.map((r) => hex(r.consumer_id)));
  // Quem está concluindo uma reserva que veio de oferta não recebe outra.
  for (const a of appointments) if ((a.state === 'RASCUNHO' || a.state === 'PENDENTE_PAGAMENTO') && (a.origin === 'waitlist' || a.origin === 'idle_offer')) out.add(hex(a.consumer_id));

  return wishes.flatMap((w): IdleCandidate[] => {
    const key = hex(w.id);
    const received = offers.filter((o) => hex(o.consumer_id) === key);
    const idle = received.filter((o) => o.kind === 'idle').map((o) => new Date(o.sent_at).getTime());
    const thisWeek = idle.filter((at) => at > s.now.getTime() - 7 * DAY).length;
    const pending = received.some((o) => o.state === 'sent' && new Date(o.expires_at) > s.now);
    if (out.has(key) || pending || thisWeek >= s.rule.max_offers_per_consumer_week) return [];
    const own = appointments.filter((a) => hex(a.consumer_id) === key);
    return [
      {
        consumerId: binToUuid(w.id),
        itemKind: w.itemKind,
        itemId: binToUuid(w.itemId),
        lastOfferAt: idle.length > 0 ? new Date(Math.max(...idle)) : null,
        lastVisitAt: w.visitedAt,
        refuses: (slot) =>
          received.some((o) => binToUuid(o.professional_id) === slot.professionalId && new Date(o.start_at).getTime() === slot.start.getTime()) ||
          own.some((a) => {
            const overlapsOwn = new Date(a.start_at) < slot.end && new Date(a.end_at) > slot.start;
            // O próprio horário cancelado ou remarcado não volta (REQ-FIL-015); com agenda marcada, a pessoa está ocupada.
            const gaveUp = a.state === 'CANCELADO_USUARIO' || a.state === 'REAGENDADO';
            return overlapsOwn && (!gaveUp || binToUuid(a.professional_id) === slot.professionalId);
          }),
      },
    ];
  });
}

export interface IdleRuntimeDeps {
  readonly spaces: () => SchedulingSpaces;
  readonly ports: () => SchedulingPorts;
  readonly cache?: (() => FreeTimeCache) | undefined;
  /** Liberação do horário ocioso (flag `scheduling.idle`), já com o snapshot lido. */
  readonly released: (tenantId: string) => Promise<boolean>;
  readonly waitlistOn: (tenantId: string) => Promise<boolean>;
  readonly now?: (() => Date) | undefined;
}

/** A cada 15 min, um tenant por vez. */
export function idleScanJob(deps: IdleRuntimeDeps) {
  return {
    name: 'idle-slot-scan',
    everyMs: 15 * 60_000,
    async run(db: Kysely<SchedulingGlobalDb>): Promise<number> {
      let total = 0;
      let limits: IdleLimits | undefined;
      let failure: unknown;
      for (const tenantId of await listAllTenantIdsFromSchemata(db)) {
        if (!(await deps.released(tenantId))) continue;
        limits ??= await currentIdleLimits(deps.spaces().platform);
        try {
          total += await scanTenant({ tenant: deps.spaces().tenant(tenantId), ports: deps.ports(), cache: deps.cache?.(), waitlistOn: await deps.waitlistOn(tenantId), now: deps.now }, tenantId, limits);
        } catch (e) {
          const code = (e as { code?: string }).code;
          // Um negócio com problema não segura os outros; a falha aparece no fim.
          if (code !== 'ER_NO_SUCH_TABLE' && code !== 'ER_BAD_DB_ERROR') failure ??= e;
        }
      }
      if (failure) throw failure;
      return total;
    },
  };
}

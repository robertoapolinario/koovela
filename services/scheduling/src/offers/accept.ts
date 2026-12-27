import type { Redis } from 'ioredis';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { createDraftAppointment } from '../appointments/create.ts';
import { freezeAppointmentVersions } from '../appointments/freeze.ts';
import type { AppointmentRow } from '../appointments/transition.ts';
import { buildAppointmentView, resolveDisplayMeta, type AppointmentView } from '../appointments/view.ts';
import { resolveBranchContext } from '../availability/free-slots.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb, SlotOfferState } from '../db.ts';
import type { SchedulingEventContext } from '../events.ts';
import { frozenIdlePrice } from '../idle/pricing.ts';
import { resolveItem } from '../waitlist/entry.ts';
import { refreshEntries, settleOffers, type OfferRow } from './state.ts';

export interface OfferDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly projections: Kysely<SchedulingProjectionsDb>;
  readonly ports: SchedulingPorts;
  readonly getRedis: () => Promise<Redis | null>;
  readonly cache?: FreeTimeCache | undefined;
  readonly now?: (() => Date) | undefined;
}

type ViewDeps = Pick<OfferDeps, 'tenant' | 'ports' | 'now'>;

export interface OfferOptionView {
  readonly offer_id: string;
  readonly start_at: string;
  readonly professional_name: string;
}

type MoneyView = ReturnType<typeof money>;

/** `Offer` do contrato waitlist-idle.openapi.yaml. */
export interface OfferView {
  /** Primeira opção ainda aberta; aceitar outra é mandar o `start_at` dela. */
  readonly offer_id: string;
  readonly state: SlotOfferState;
  readonly business_name: string;
  readonly business_slug: string;
  readonly branch_name: string;
  readonly item_name: string;
  readonly timezone: string;
  readonly expires_at: string;
  /** Já com o desconto, quando é oferta de horário ocioso. */
  readonly price: MoneyView | null;
  /** Desconto do horário ocioso em pontos-base; ausente na vaga da fila. */
  readonly discount_bps?: number;
  /** Sinal que a política exige desta pessoa para reservar (REQ-FIL-014; spec 010). */
  readonly deposit: MoneyView | null;
  readonly options: readonly OfferOptionView[];
}

interface Who {
  readonly tenantId: string;
  readonly consumerId: string;
  readonly offerId: string;
  readonly correlationId: string;
}

/** Erros da reserva que querem dizer que o horário não está mais livre. */
const SLOT_GONE = new Set(['scheduling.slot_taken', 'scheduling.outside_work_hours', 'scheduling.time_off_conflict', 'scheduling.professional_ineligible']);

const alreadyFilled = () => new AppError('offer.slot_already_filled', 409);
const expired = () => new AppError('offer.expired', 410);
const isOpen = (o: OfferRow, now: Date) => o.state === 'sent' && new Date(o.expires_at) > now;
const consumerCtx = (w: Who): SchedulingEventContext => ({ tenantId: w.tenantId, actorType: 'user', actorId: w.consumerId, correlationId: w.correlationId });

/** A oferta e as outras opções do mesmo aviso; nada se for de outra pessoa. */
async function loadGroup(tenant: Kysely<SchedulingTenantDb>, consumerId: string, offerId: string): Promise<{ offer: OfferRow; group: OfferRow[] }> {
  const offer = await tenant.selectFrom('scheduling_slot_offer').selectAll().where('offer_id', '=', uuidToBin(offerId)).where('consumer_id', '=', uuidToBin(consumerId)).executeTakeFirst();
  if (!offer) throw new AppError('offer.not_found', 404);
  const group = await tenant.selectFrom('scheduling_slot_offer').selectAll().where('offer_group_id', '=', offer.offer_group_id).orderBy('start_at').orderBy('offer_id').execute();
  return { offer, group };
}

function closedReason(offer: OfferRow): AppError {
  return offer.state === 'lost' ? alreadyFilled() : expired();
}

export async function getOffer(deps: ViewDeps, who: Omit<Who, 'correlationId'>): Promise<OfferView> {
  const now = deps.now?.() ?? new Date();
  const { offer, group } = await loadGroup(deps.tenant, who.consumerId, who.offerId);
  if (!group.some((o) => isOpen(o, now))) throw closedReason(offer);
  return viewOf(deps, who.tenantId, group, now);
}

/** Ofertas no prazo do consumidor neste tenant, para a tela da fila. */
export async function listOpenOffers(deps: ViewDeps, tenantId: string, consumerId: string): Promise<OfferView[]> {
  const now = deps.now?.() ?? new Date();
  const rows = await deps.tenant
    .selectFrom('scheduling_slot_offer')
    .selectAll()
    .where('consumer_id', '=', uuidToBin(consumerId))
    .where('state', '=', 'sent')
    .where('expires_at', '>', now)
    .orderBy('start_at')
    .orderBy('offer_id')
    .execute();
  const groups = new Map<string, OfferRow[]>();
  for (const r of rows) groups.set(r.offer_group_id.toString('hex'), [...(groups.get(r.offer_group_id.toString('hex')) ?? []), r]);
  return Promise.all([...groups.values()].map((g) => viewOf(deps, tenantId, g, now)));
}

async function viewOf(deps: ViewDeps, tenantId: string, group: readonly OfferRow[], now: Date): Promise<OfferView> {
  const open = group.filter((o) => isOpen(o, now));
  const first = open[0] ?? group[0]!;
  const branchId = binToUuid(first.branch_id);
  const itemId = binToUuid(first.item_id);
  const consumerId = binToUuid(first.consumer_id);
  const where = { tenantId, branchId, itemKind: first.item_kind, itemId };
  const ctx = await resolveBranchContext(deps.ports, tenantId, branchId).catch(() => null);
  const [item, professionals, quote] = await Promise.all([
    resolveItem(deps.ports, where, now).catch(() => null),
    deps.ports.workforce.listEligibleProfessionals(where).catch(() => []),
    // Preço e sinal ajudam a decidir, mas a falta deles não pode esconder a vaga: a revisão do agendamento mostra os dois.
    ctx
      ? quoteOf(deps.ports, { ...where, businessId: ctx.business.business_id, professionalId: binToUuid(first.professional_id), at: new Date(first.start_at), consumerId, offeredCents: first.price_cents === null ? null : BigInt(first.price_cents) }).catch(() => null)
      : null,
  ]);
  const showPrice = ctx?.business.price_display === 'public';
  return {
    offer_id: binToUuid(first.offer_id),
    state: open.length > 0 ? 'sent' : first.state,
    business_name: ctx?.business.name ?? 'Estabelecimento',
    business_slug: ctx?.business.slug ?? '',
    branch_name: ctx?.branch.name ?? 'Unidade',
    item_name: item?.name ?? 'Serviço',
    timezone: ctx?.branch.timezone || 'America/Sao_Paulo',
    expires_at: new Date(first.expires_at).toISOString(),
    price: showPrice && quote ? money(quote.priceCents) : null,
    ...(first.discount_bps === null ? {} : { discount_bps: first.discount_bps }),
    deposit: quote?.depositCents ? money(quote.depositCents) : null,
    options: open.map((o) => ({
      offer_id: binToUuid(o.offer_id),
      start_at: new Date(o.start_at).toISOString(),
      professional_name: professionals.find((p) => p.professional_id === binToUuid(o.professional_id))?.display_name ?? 'Profissional',
    })),
  };
}

const money = (cents: bigint) => ({ amount_cents: Number(cents), currency: 'BRL' as const });

/** Preço vigente e sinal exigido, pelas mesmas regras que o agendamento congela (009) e cobra (010 e 012). */
async function quoteOf(
  ports: SchedulingPorts,
  q: { readonly tenantId: string; readonly businessId: string; readonly branchId: string; readonly itemKind: 'service' | 'combo'; readonly itemId: string; readonly professionalId: string; readonly at: Date; readonly consumerId: string; readonly offeredCents: bigint | null },
): Promise<{ readonly priceCents: bigint; readonly depositCents: bigint | null }> {
  const { priceSnapshotCents } = await freezeAppointmentVersions(ports, q);
  const { netCents: priceCents } = frozenIdlePrice(priceSnapshotCents, q.offeredCents ?? priceSnapshotCents);
  const policy = await ports.policy?.getActivePolicyVersion?.({ ...q, priceCents });
  return { priceCents, depositCents: policy?.requires_payment ? (policy.deposit_cents ?? null) : null };
}

/**
 * Aceite (T007; REQ-FIL-013/014): segura o horário pela 008 e abre o rascunho da 009 numa transação só. A célula da
 * agenda decide quem ficou com o horário; na mesma transação as outras opções da pessoa são dispensadas e as
 * ofertas concorrentes são marcadas como perdidas.
 */
export async function acceptOffer(deps: OfferDeps, who: Who & { readonly startAt?: string | undefined; readonly channel: 'consumer_app' | 'consumer_web' }): Promise<AppointmentView> {
  const now = deps.now?.() ?? new Date();
  const { offer: asked, group } = await loadGroup(deps.tenant, who.consumerId, who.offerId);
  const at = who.startAt ? new Date(who.startAt).getTime() : new Date(asked.start_at).getTime();
  const chosen = [asked, ...group].find((o) => new Date(o.start_at).getTime() === at);
  if (!chosen) throw new AppError('offer.not_found', 404);
  // Toque repetido: devolve a reserva que a pessoa já abriu com esta oferta.
  if (chosen.state === 'accepted') {
    const own = await draftOf(deps, who.tenantId, chosen);
    if (own) return own;
  }
  if (!isOpen(chosen, now)) throw closedReason(chosen);

  const branchId = binToUuid(chosen.branch_id);
  const ctx = await resolveBranchContext(deps.ports, who.tenantId, branchId);
  try {
    return await createDraftAppointment(deps, {
      tenantId: who.tenantId,
      slug: ctx?.business.slug ?? '',
      consumerId: who.consumerId,
      branchId,
      itemKind: chosen.item_kind,
      itemId: binToUuid(chosen.item_id),
      professionalId: binToUuid(chosen.professional_id),
      startIso: new Date(chosen.start_at).toISOString(),
      src: 'direct',
      channel: who.channel,
      slotOffer: {
        offerId: binToUuid(chosen.offer_id),
        origin: originOf(chosen),
        ...(chosen.price_cents === null ? {} : { priceCents: BigInt(chosen.price_cents) }),
        async onDraft(trx) {
          const event = consumerCtx(who);
          // Venceu ou foi dispensada enquanto a reserva era feita: desfaz tudo.
          if ((await settleOffers(trx, [chosen], 'accepted', now, event)) === 0) throw expired();
          await settleOffers(trx, group.filter((o) => !o.offer_id.equals(chosen.offer_id)), 'declined', now, event);
          const rivals = await trx
            .selectFrom('scheduling_slot_offer')
            .selectAll()
            .where('professional_id', '=', chosen.professional_id)
            .where('state', '=', 'sent')
            .where('start_at', '<', chosen.end_at)
            .where('end_at', '>', chosen.start_at)
            .orderBy('offer_id')
            .execute();
          await settleOffers(trx, rivals, 'lost', now, event);
          await refreshEntries(trx, [chosen.entry_id, ...rivals.map((r) => r.entry_id)], now);
        },
      },
      correlationId: who.correlationId,
    });
  } catch (err) {
    if (!(err instanceof AppError) || !SLOT_GONE.has(err.code)) throw err;
    await deps.tenant.transaction().execute(async (trx) => {
      await settleOffers(trx, [chosen], 'lost', now, consumerCtx(who));
      await refreshEntries(trx, [chosen.entry_id], now);
    });
    throw alreadyFilled();
  }
}

const originOf = (o: OfferRow): 'idle_offer' | 'waitlist' => (o.kind === 'idle' ? 'idle_offer' : 'waitlist');

async function draftOf(deps: OfferDeps, tenantId: string, offer: OfferRow): Promise<AppointmentView | null> {
  const row = (await deps.tenant
    .selectFrom('scheduling_appointment')
    .selectAll()
    .where('origin', '=', originOf(offer))
    .where('consumer_id', '=', offer.consumer_id)
    .where('origin_ref', '=', binToUuid(offer.offer_id))
    .where('state', 'in', ['RASCUNHO', 'PENDENTE_PAGAMENTO', 'CONFIRMADO'])
    .executeTakeFirst()) as AppointmentRow | undefined;
  return row ? buildAppointmentView(deps.tenant, row, await resolveDisplayMeta(deps, { tenantId, row })) : null;
}

/** "Dispensar" (D61): recusa todas as opções do aviso; a pessoa continua na fila para as próximas vagas. */
export async function dismissOffer(deps: Pick<OfferDeps, 'tenant' | 'now'>, who: Who): Promise<void> {
  const now = deps.now?.() ?? new Date();
  const { offer, group } = await loadGroup(deps.tenant, who.consumerId, who.offerId);
  const open = group.filter((o) => isOpen(o, now));
  if (open.length === 0) {
    if (offer.state === 'declined') return;
    throw closedReason(offer);
  }
  await deps.tenant.transaction().execute(async (trx) => {
    await settleOffers(trx, open, 'declined', now, consumerCtx(who));
    await refreshEntries(trx, [offer.entry_id], now);
  });
}

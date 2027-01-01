import { createEvent } from 'ics';
import type { AppointmentState } from '@koovela/domain-appointment-state';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import type { NoteCrypto } from '../crypto.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { policyVersionOf } from '../policy/consequence.ts';
import { consumerActionsAllowed } from '../policy/app-actions.ts';
import { allowedActionsFor, type ConsumerAllowedAction } from '../projections/consumer-index.ts';
import { paymentSourceOf } from './package-sessions.ts';
import { parseFrozen, type AppointmentRow } from './transition.ts';

export interface MoneyJson {
  readonly amount_cents: ReturnType<typeof Number>;
  readonly currency: 'BRL';
}

export interface AppointmentView {
  readonly appointment_id: string;
  readonly business_id: string;
  readonly branch_id: string;
  readonly item_kind: 'service' | 'combo';
  readonly item_id: string;
  readonly state: AppointmentState;
  readonly business: { readonly name: string; readonly slug: string };
  readonly branch: {
    readonly name: string;
    readonly address_full: string | null;
    readonly neighborhood: string | null;
    readonly geo_point: { readonly lat: number; readonly lng: number } | null;
  };
  readonly service_name: string;
  readonly professional: { readonly professional_id: string; readonly display_name: string };
  readonly start_at: string;
  readonly end_at: string;
  readonly timezone: string;
  readonly hold_expires_at: string | null;
  readonly rescheduled_from_id: string | null;
  readonly price?: MoneyJson | null | undefined;
  readonly loyalty_discount: MoneyJson | null;
  readonly gift_card_applied: MoneyJson | null;
  readonly campaign_discount: MoneyJson | null;
  readonly final_amount: MoneyJson | null;
  readonly frozen: Record<string, string | null>;
  /** Só quando o agendamento usa sessão de pacote (T057). */
  readonly payment_source?: { readonly kind: 'balance'; readonly account_id: string } | undefined;
  readonly establishment_unavailable: boolean;
  readonly recorded_offline: boolean;
  readonly offline_conflict: boolean;
  readonly allowed_actions: ConsumerAllowedAction[];
  readonly policy_consequences: {
    readonly can_reschedule: boolean;
    readonly can_cancel: boolean;
    readonly text: string;
  };
}

export interface StaffAppointmentView extends AppointmentView {
  readonly consumer_id: string;
  readonly consumer_display_name: string | null;
  readonly origin: string;
  readonly channel: string;
  readonly consumer_chose_professional: boolean;
  readonly note: string | null;
}

const CONFIRMED_STATES: ReadonlySet<AppointmentState> = new Set([
  'CONFIRMADO',
  'EM_ATENDIMENTO',
  'CONCLUIDO',
]);

/** Sem política da 010 no negócio, não há multa. */
const DEFAULT_POLICY_TEXT = 'Cancelamento gratuito até o horário agendado.';

function toMoney(cents: bigint | string | null | undefined): MoneyJson | null {
  if (cents === null || cents === undefined) return null;
  const n = typeof cents === 'bigint' ? Number(cents) : Number(BigInt(String(cents)));
  return { amount_cents: n, currency: 'BRL' };
}

export interface DisplayMeta {
  readonly businessName: string;
  readonly businessSlug: string;
  readonly branchName: string;
  readonly addressFull: string | null;
  readonly neighborhood: string | null;
  readonly geoPoint: { readonly lat: number; readonly lng: number } | null;
  readonly serviceName: string;
  readonly professionalDisplayName: string;
  readonly priceDisplay: 'public' | 'never';
  readonly unavailable: boolean;
}

export async function resolveDisplayMeta(
  deps: {
    readonly ports: SchedulingPorts;
    readonly projections?: Kysely<SchedulingProjectionsDb> | undefined;
  },
  input: {
    readonly tenantId: string;
    readonly row: AppointmentRow;
    readonly slugHint?: string | undefined;
    readonly serviceNameHint?: string | undefined;
    readonly professionalNameHint?: string | undefined;
  },
): Promise<DisplayMeta> {
  const businessId = binToUuid(input.row.business_id);
  const branchId = binToUuid(input.row.branch_id);
  const proId = binToUuid(input.row.professional_id);
  const appointmentId = binToUuid(input.row.appointment_id);
  const consumerId = binToUuid(input.row.consumer_id);

  let businessName = 'Estabelecimento';
  let businessSlug = input.slugHint ?? '';
  let branchName = 'Unidade';
  let addressFull: string | null = null;
  let neighborhood: string | null = null;
  let geoPoint: { readonly lat: number; readonly lng: number } | null = null;
  let priceDisplay: 'public' | 'never' = 'public';
  let serviceName = input.serviceNameHint ?? 'Serviço';
  let professionalDisplayName = input.professionalNameHint ?? 'Profissional';
  let unavailable = false;

  if (deps.projections) {
    const idx = await deps.projections
      .selectFrom('scheduling_consumer_appointments_index')
      .selectAll()
      .where('consumer_id', '=', uuidToBin(consumerId))
      .where('tenant_id', '=', uuidToBin(input.tenantId))
      .where('appointment_id', '=', uuidToBin(appointmentId))
      .executeTakeFirst();
    if (idx) {
      businessName = idx.business_name;
      businessSlug = idx.business_slug;
      branchName = idx.branch_name;
      serviceName = idx.service_name;
      professionalDisplayName = idx.professional_display_name;
      unavailable = Boolean(Number(idx.establishment_unavailable));
    }
  }

  const summaries = await deps.ports.tenancy.getBusinessesSummary({ tenantId: input.tenantId }).catch(() => []);
  const biz = summaries.find((b) => b.business_id === businessId) ?? summaries[0];
  if (biz) {
    priceDisplay = biz.price_display;
    if (biz.name) businessName = biz.name;
    if (biz.slug) businessSlug = biz.slug;
    const br = biz.branches.find((b) => b.branch_id === branchId);
    if (br) {
      branchName = br.name;
      addressFull = br.address_full ?? null;
      neighborhood = br.neighborhood ?? null;
      geoPoint = br.geo_point ?? null;
    }
  }

  if (businessSlug && deps.ports.tenancy.getPublicBusiness && (!addressFull || businessName === 'Estabelecimento')) {
    const pub = await deps.ports.tenancy.getPublicBusiness({ tenantId: input.tenantId, slug: businessSlug }).catch(() => null);
    if (pub) {
      businessName = pub.name;
      const br = pub.branches.find((b) => b.branch_id === branchId);
      if (br) {
        branchName = br.name;
        if (!addressFull) addressFull = br.address_display ?? null;
        if (!neighborhood) neighborhood = br.neighborhood ?? null;
        if (!geoPoint) geoPoint = br.public_geo_point ?? null;
      }
    }
  }

  if (serviceName === 'Serviço') {
    const itemId = binToUuid(input.row.item_id);
    if (input.row.item_kind === 'service') {
      const svc = await deps.ports.catalog
        .getServiceVersionAt({ tenantId: input.tenantId, serviceId: itemId, branchId, at: new Date(input.row.start_at) })
        .catch(() => null);
      if (svc?.name) serviceName = svc.name;
    } else {
      const plan = await deps.ports.catalog
        .getComboPlan({ tenantId: input.tenantId, comboId: itemId, branchId, at: new Date(input.row.start_at) })
        .catch(() => null);
      if (plan?.name) serviceName = plan.name;
    }
  }

  if (professionalDisplayName === 'Profissional') {
    const eligible = await deps.ports.workforce
      .listEligibleProfessionals({
        tenantId: input.tenantId,
        branchId,
        itemKind: input.row.item_kind,
        itemId: binToUuid(input.row.item_id),
      })
      .catch(() => []);
    const found = eligible.find((p) => p.professional_id === proId);
    if (found?.display_name) professionalDisplayName = found.display_name;
  }

  return {
    businessName,
    businessSlug,
    branchName,
    addressFull,
    neighborhood,
    geoPoint,
    serviceName,
    professionalDisplayName,
    priceDisplay,
    unavailable,
  };
}

export async function buildAppointmentView(
  db: Kysely<SchedulingTenantDb> | Transaction<SchedulingTenantDb>,
  row: AppointmentRow,
  meta: DisplayMeta,
  /** Instante da consulta do próprio consumidor: aplica o que a política deixa fazer pelo app (REQ-POL-020). */
  consumerAt?: Date,
): Promise<AppointmentView> {
  const occRow = row.occupancy_id
    ? await db
        .selectFrom('scheduling_occupancy')
        .select(['kind', 'expires_at', 'released_at'])
        .where('occupancy_id', '=', row.occupancy_id)
        .executeTakeFirst()
    : undefined;

  const holdExpiresAt =
    occRow && occRow.kind === 'hold' && occRow.released_at === null && occRow.expires_at
      ? new Date(occRow.expires_at).toISOString()
      : null;

  const byPolicy = consumerAt && !meta.unavailable ? await consumerActionsAllowed(db, row, consumerAt) : null;
  const actions = allowedActionsFor(row.state, meta.unavailable).filter(
    (a) => !byPolicy || ((a !== 'reschedule' || byPolicy.canReschedule) && (a !== 'cancel' || byPolicy.canCancel)),
  );
  const isConfirmedOrLater = CONFIRMED_STATES.has(row.state);

  const loyaltyCents = BigInt(row.loyalty_discount_cents ?? 0);
  const giftCents = BigInt(row.gift_card_applied_cents ?? 0);
  const campaignCents = BigInt(row.campaign_discount_cents ?? 0);

  const frozen = parseFrozen(row.frozen);
  const paymentSource = paymentSourceOf(frozen);
  // O texto é o da política que vai valer: a mesma versão que calcula a multa (REQ-POL-011, SC-003).
  const policy = await policyVersionOf(db, row, new Date());
  return {
    appointment_id: binToUuid(row.appointment_id),
    business_id: binToUuid(row.business_id),
    branch_id: binToUuid(row.branch_id),
    item_kind: row.item_kind,
    item_id: binToUuid(row.item_id),
    state: row.state,
    business: { name: meta.businessName, slug: meta.businessSlug },
    branch: {
      name: meta.branchName,
      address_full: isConfirmedOrLater ? meta.addressFull : null,
      neighborhood: meta.neighborhood,
      geo_point: isConfirmedOrLater ? meta.geoPoint : null,
    },
    service_name: meta.serviceName,
    professional: {
      professional_id: binToUuid(row.professional_id),
      display_name: meta.professionalDisplayName,
    },
    start_at: new Date(row.start_at).toISOString(),
    end_at: new Date(row.end_at).toISOString(),
    timezone: row.timezone,
    hold_expires_at: holdExpiresAt,
    rescheduled_from_id: row.rescheduled_from_id ? binToUuid(row.rescheduled_from_id) : null,
    price: meta.priceDisplay === 'never' ? null : toMoney(row.price_snapshot_cents),
    loyalty_discount: loyaltyCents > 0n ? toMoney(loyaltyCents) : null,
    gift_card_applied: giftCents > 0n ? toMoney(giftCents) : null,
    campaign_discount: campaignCents > 0n ? toMoney(campaignCents) : null,
    final_amount: toMoney(row.final_amount_cents),
    frozen,
    ...(paymentSource ? { payment_source: paymentSource } : {}),
    establishment_unavailable: meta.unavailable,
    recorded_offline: Boolean(Number(row.recorded_offline)),
    offline_conflict: false,
    allowed_actions: actions,
    policy_consequences: {
      can_reschedule: actions.includes('reschedule'),
      can_cancel: actions.includes('cancel'),
      text: policy?.display_text ?? DEFAULT_POLICY_TEXT,
    },
  };
}

export async function buildStaffAppointmentView(
  db: Kysely<SchedulingTenantDb> | Transaction<SchedulingTenantDb>,
  row: AppointmentRow,
  meta: DisplayMeta,
  opts: {
    readonly canViewBranchNote: boolean;
    readonly noteCrypto: NoteCrypto;
  },
): Promise<StaffAppointmentView> {
  const base = await buildAppointmentView(db, row, meta);
  const link = await db
    .selectFrom('scheduling_client_link')
    .select('display_name_cache')
    .where('consumer_id', '=', row.consumer_id)
    .executeTakeFirst();

  // Observação cifrada visível APENAS para a equipe da filial do agendamento (REQ-AGE-018)
  const note = opts.canViewBranchNote && row.note ? opts.noteCrypto.open(row.note) : null;

  return {
    ...base,
    branch: {
      ...base.branch,
      address_full: meta.addressFull,
      geo_point: meta.geoPoint,
    },
    consumer_id: binToUuid(row.consumer_id),
    consumer_display_name: link?.display_name_cache ?? null,
    origin: row.origin,
    channel: row.channel,
    consumer_chose_professional: Boolean(Number(row.consumer_chose_professional)),
    note,
  };
}

export function generateAppointmentIcs(view: AppointmentView): string {
  const start = new Date(view.start_at);
  const end = new Date(view.end_at);
  const durationMin = Math.max(5, Math.round((end.getTime() - start.getTime()) / 60_000));
  const { error, value } = createEvent({
    uid: `${view.appointment_id}@koovela.com`,
    title: `${view.service_name} — ${view.business.name}`,
    description: `Profissional: ${view.professional.display_name}\nUnidade: ${view.branch.name}\nFuso: ${view.timezone}`,
    location: view.branch.address_full ?? view.branch.neighborhood ?? view.branch.name,
    start: [
      start.getUTCFullYear(),
      start.getUTCMonth() + 1,
      start.getUTCDate(),
      start.getUTCHours(),
      start.getUTCMinutes(),
    ],
    startInputType: 'utc',
    duration: { minutes: durationMin },
    status: view.state === 'CANCELADO_USUARIO' || view.state === 'CANCELADO_ESTABELECIMENTO' ? 'CANCELLED' : 'CONFIRMED',
    ...(view.branch.geo_point ? { geo: { lat: view.branch.geo_point.lat, lon: view.branch.geo_point.lng } } : {}),
  });
  if (error || !value) {
    throw error ?? new Error('falha ao gerar arquivo .ics');
  }
  return value;
}

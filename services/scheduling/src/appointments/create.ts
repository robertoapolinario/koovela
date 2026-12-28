import type { Redis } from 'ioredis';
import type { Kysely, Transaction } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { publishAgendaEvent } from '../agenda/stream.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { NoteCrypto } from '../crypto.ts';
import type { AppointmentChannel, AppointmentOrigin, OccupancyOrigin, SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { frozenIdlePrice } from '../idle/pricing.ts';
import { createOccupancy } from '../occupancy/write.ts';
import { upsertConsumerAppointmentIndex } from '../projections/consumer-index.ts';
import { assertFutureLimitForConsumer } from './counters.ts';
import { freezeAppointmentVersions } from './freeze.ts';
import { packageSessionFrozen } from './package-sessions.ts';
import { recordDraftTransition, type AppointmentRow } from './transition.ts';
import { buildAppointmentView, resolveDisplayMeta, type AppointmentView } from './view.ts';

export interface CreateDraftDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly projections: Kysely<SchedulingProjectionsDb>;
  readonly ports: SchedulingPorts;
  readonly getRedis: () => Promise<Redis | null>;
  readonly cache?: FreeTimeCache | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface CreateDraftInput {
  readonly tenantId: string;
  readonly slug: string;
  readonly consumerId: string;
  readonly consumerDisplayName?: string | undefined;
  readonly branchId: string;
  readonly itemKind: 'service' | 'combo';
  readonly itemId: string;
  readonly professionalId?: string | null | undefined;
  readonly subjectId?: string | null | undefined;
  readonly startIso: string;
  readonly src: 'link' | 'qr' | 'direct';
  readonly channel: Extract<AppointmentChannel, 'consumer_app' | 'consumer_web'>;
  readonly campaignToken?: string | null | undefined;
  readonly originRef?: string | null | undefined;
  /** Sessão de um pacote que o consumidor já tem (T057): a confirmação reserva em vez de cobrar. */
  readonly balanceAccountId?: string | null | undefined;
  /** Oferta aceita, da fila ou de horário ocioso (spec 014, T047): vira a origem, com o id da oferta em `origin_ref`. */
  readonly slotOffer?:
    | {
        readonly offerId: string;
        readonly origin: Extract<AppointmentOrigin, 'waitlist' | 'idle_offer'>;
        /** Preço prometido na oferta com desconto; sem ele, vale o preço vigente. */
        readonly priceCents?: bigint | undefined;
        onDraft(trx: Transaction<SchedulingTenantDb>): Promise<void>;
      }
    | undefined;
  readonly correlationId: string;
}

/**
 * Passo 1 do fluxo público/consumidor (T011; REQ-AGE-010/011/015/017):
 * valida negócio/filial públicos, checa limite de 5 futuros, grava ocupação `hold` (10 min)
 * e rascunho `RASCUNHO` na mesma transação, congela versões vigentes e indexa `Meus agendamentos`.
 */
export async function createDraftAppointment(
  deps: CreateDraftDeps,
  input: CreateDraftInput,
): Promise<AppointmentView> {
  const now = deps.now?.() ?? new Date();
  const startAt = new Date(input.startIso);
  if (Number.isNaN(startAt.getTime())) {
    throw new AppError('validation.failed', 400);
  }

  const tenantState = await deps.ports.tenancy.getTenantState({ tenantId: input.tenantId });
  if (tenantState !== 'active') {
    throw new AppError('scheduling.tenant_inactive', 403);
  }

  const summaries = await deps.ports.tenancy.getBusinessesSummary({ tenantId: input.tenantId });
  const business = summaries.find((b) => b.branches.some((br) => br.branch_id === input.branchId));
  if (!business) {
    throw new AppError('scheduling.branch_not_bookable', 404);
  }
  const branch = business.branches.find((b) => b.branch_id === input.branchId)!;
  if (business.state === 'unpublished' || branch.state === 'paused' || branch.state === 'closed') {
    throw new AppError('scheduling.branch_not_bookable', 422);
  }

  const origin: AppointmentOrigin = input.slotOffer?.origin ?? (input.campaignToken ? 'campaign' : input.src);
  const occOrigin: OccupancyOrigin = input.slotOffer?.origin ?? input.channel;
  const appointmentId = newId();
  const appointmentBin = uuidToBin(appointmentId);
  const businessBin = uuidToBin(business.business_id);
  const branchBin = uuidToBin(input.branchId);
  const consumerBin = uuidToBin(input.consumerId);
  const itemBin = uuidToBin(input.itemId);

  const prefrozen = input.professionalId
    ? await freezeAppointmentVersions(deps.ports, {
        tenantId: input.tenantId,
        businessId: business.business_id,
        branchId: input.branchId,
        itemKind: input.itemKind,
        itemId: input.itemId,
        professionalId: input.professionalId,
        at: startAt,
        requirePublicVisibility: true,
        slug: input.slug,
      })
    : null;

  const created = await deps.tenant.transaction().execute(async (trx) => {
    await assertFutureLimitForConsumer(trx, {
      businessId: business.business_id,
      consumerId: input.consumerId,
    });

    const occ = await createOccupancy(
      {
        tenant: deps.tenant,
        trx,
        projections: deps.projections,
        ports: deps.ports,
        getRedis: deps.getRedis,
        cache: deps.cache,
        now: deps.now,
      },
      {
        tenantId: input.tenantId,
        branch_id: input.branchId,
        item_kind: input.itemKind,
        item_id: input.itemId,
        professional_id: input.professionalId ?? null,
        subject_id: input.subjectId ?? null,
        start: startAt.toISOString(),
        origin: occOrigin,
        consumer_id: input.consumerId,
        kind: 'hold',
        appointment_id: appointmentId,
        correlationId: input.correlationId,
      },
    );

    const frozenResult =
      prefrozen ??
      (await freezeAppointmentVersions(deps.ports, {
        tenantId: input.tenantId,
        businessId: business.business_id,
        branchId: input.branchId,
        itemKind: input.itemKind,
        itemId: input.itemId,
        professionalId: occ.professional_id,
        at: startAt,
        requirePublicVisibility: true,
        slug: input.slug,
      }));

    const proBin = uuidToBin(occ.professional_id);
    const fullPriceCents = frozenResult.priceSnapshotCents;
    const price = frozenIdlePrice(fullPriceCents, input.slotOffer?.priceCents ?? fullPriceCents);
    const timezone = branch.timezone || 'America/Sao_Paulo';

    await trx
      .insertInto('scheduling_appointment')
      .values({
        appointment_id: appointmentBin,
        business_id: businessBin,
        branch_id: branchBin,
        consumer_id: consumerBin,
        subject_id: input.subjectId ? uuidToBin(input.subjectId) : null,
        professional_id: proBin,
        item_kind: input.itemKind,
        item_id: itemBin,
        start_at: new Date(occ.shown_start),
        end_at: new Date(occ.shown_end),
        timezone,
        state: 'RASCUNHO',
        origin_ref: input.slotOffer?.offerId ?? input.originRef ?? null,
        origin,
        channel: input.channel,
        consumer_chose_professional: Boolean(input.professionalId),
        note: null,
        occupancy_id: uuidToBin(occ.occupancy_id),
        rescheduled_from_id: null,
        price_snapshot_cents: price.netCents,
        idle_discount_cents: price.discountCents,
        currency: 'BRL',
        gift_card_applied_cents: 0n,
        gift_card_id: null,
        campaign_discount_cents: 0n,
        campaign_id: null,
        loyalty_discount_cents: 0n,
        loyalty_redemption_id: null,
        final_amount_cents: null,
        frozen: JSON.stringify(
          input.balanceAccountId
            ? { ...frozenResult.frozen, ...packageSessionFrozen(input.balanceAccountId, appointmentId) }
            : frozenResult.frozen,
        ),
        checked_in_at: null,
        checked_out_at: null,
        recorded_offline: false,
        created_by: consumerBin,
        created_at: now,
        updated_at: now,
      })
      .execute();

    const steps = occ.steps?.length
      ? occ.steps
      : [
          {
            step_index: 1,
            occupancy_id: occ.occupancy_id,
            shown_start: occ.shown_start,
            shown_end: occ.shown_end,
          },
        ];

    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]!;
      const sv = frozenResult.stepVersions[i];
      await trx
        .insertInto('scheduling_appointment_step')
        .values({
          appointment_id: appointmentBin,
          step_index: s.step_index,
          service_id: uuidToBin(sv?.service_id ?? input.itemId),
          service_version_id: uuidToBin(sv?.service_version_id ?? frozenResult.frozen.service_version_id ?? input.itemId),
          start_at: new Date(s.shown_start),
          end_at: new Date(s.shown_end),
          occupancy_id: uuidToBin(s.occupancy_id),
          checked_in_at: null,
          checked_out_at: null,
        })
        .execute();
    }

    await trx
      .insertInto('scheduling_client_link')
      .values({
        consumer_id: consumerBin,
        first_appointment_at: now,
        display_name_cache: (input.consumerDisplayName ?? 'Cliente').slice(0, 120),
        pre_registered: false,
        updated_at: now,
      })
      .onDuplicateKeyUpdate({ updated_at: now })
      .execute();

    const row = await trx
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', appointmentBin)
      .executeTakeFirstOrThrow();

    await recordDraftTransition(trx, {
      tenantId: input.tenantId,
      row,
      actorType: 'consumer',
      actorId: input.consumerId,
      origin,
      occurredAt: now,
      correlationId: input.correlationId,
    });

    await input.slotOffer?.onDraft(trx);

    return { row, frozenResult };
  });

  const meta = await resolveDisplayMeta(
    { ports: deps.ports, projections: deps.projections },
    {
      tenantId: input.tenantId,
      row: created.row as AppointmentRow,
      slugHint: input.slug,
      professionalNameHint: created.frozenResult.professionalDisplayName || undefined,
    },
  );

  await upsertConsumerAppointmentIndex(deps.projections, {
    consumer_id: input.consumerId,
    tenant_id: input.tenantId,
    appointment_id: appointmentId,
    item_kind: input.itemKind,
    item_id: input.itemId,
    business_name: meta.businessName,
    business_slug: meta.businessSlug || input.slug,
    branch_id: input.branchId,
    branch_name: meta.branchName,
    service_name: meta.serviceName,
    professional_id: binToUuid(created.row.professional_id),
    professional_display_name: meta.professionalDisplayName,
    start_at: new Date(created.row.start_at),
    end_at: new Date(created.row.end_at),
    timezone: created.row.timezone,
    state: 'RASCUNHO',
    establishment_unavailable: false,
  });

  publishAgendaEvent({
    tenantId: input.tenantId,
    branchId: input.branchId,
    appointmentId,
    state: 'RASCUNHO',
    eventType: 'scheduling.appointment.drafted.v1',
    occurredAt: now,
  });

  return buildAppointmentView(deps.tenant, created.row as AppointmentRow, meta);
}

export type DraftNoteSealUnused = NoteCrypto;

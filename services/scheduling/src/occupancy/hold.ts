import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Selectable, Transaction } from 'kysely';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { syncAndDetectCrossTenantConflict } from '../cross-tenant/detect.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { enqueueSchedulingEvent } from '../events.ts';
import { notFound } from '../context.ts';
import { SlotTakenError } from '../http/problem.ts';
import { findSlotAlternatives } from './alternatives.ts';
import { releaseOccupancy } from './release.ts';
import { MAX_HOLD_TOTAL_MS, type OccupancyView } from './write.ts';

type OccupancyRow = Selectable<SchedulingTenantDb['scheduling_occupancy']>;

function rowToView(r: OccupancyRow, steps?: readonly OccupancyRow[]): OccupancyView {
  return {
    occupancy_id: binToUuid(r.occupancy_id),
    parent_occupancy_id: r.parent_occupancy_id ? binToUuid(r.parent_occupancy_id) : null,
    kind: r.kind === 'hold' ? 'hold' : 'definitive',
    branch_id: binToUuid(r.branch_id),
    professional_id: binToUuid(r.professional_id),
    resource_id: r.resource_id ? binToUuid(r.resource_id) : null,
    shown_start: new Date(r.shown_start).toISOString(),
    shown_end: new Date(r.shown_end).toISOString(),
    protected_start: new Date(r.protected_start).toISOString(),
    protected_end: new Date(r.protected_end).toISOString(),
    expires_at: r.expires_at ? new Date(r.expires_at).toISOString() : null,
    extended: Boolean(Number(r.extended)),
    origin: r.origin,
    appointment_id: r.appointment_id ? binToUuid(r.appointment_id) : null,
    duration_rule_version_id: r.duration_rule_version_id ? binToUuid(r.duration_rule_version_id) : null,
    override_reason: r.override_reason,
    released_at: r.released_at ? new Date(r.released_at).toISOString() : null,
    ...(steps && steps.length > 0
      ? {
          steps: steps.map((s) => ({
            step_index: s.step_index ?? 1,
            occupancy_id: binToUuid(s.occupancy_id),
            professional_id: binToUuid(s.professional_id),
            shown_start: new Date(s.shown_start).toISOString(),
            shown_end: new Date(s.shown_end).toISOString(),
            protected_start: new Date(s.protected_start).toISOString(),
            protected_end: new Date(s.protected_end).toISOString(),
          })),
        }
      : {}),
  };
}

/**
 * Estende uma reserva temporária uma única vez até o teto de 30 minutos a partir da criação (T031; REQ-AGD-031).
 */
export async function extendHold(
  deps: { readonly tenant: Kysely<SchedulingTenantDb>; readonly trx?: Transaction<SchedulingTenantDb> | undefined; readonly now?: (() => Date) | undefined },
  input: { readonly tenantId: string; readonly occupancyId: string; readonly correlationId: string },
): Promise<OccupancyView> {
  if (!/^[0-9a-f-]{36}$/i.test(input.occupancyId)) throw notFound();
  const now = deps.now?.() ?? new Date();
  const occBin = uuidToBin(input.occupancyId);

  const run = async (trx: Transaction<SchedulingTenantDb>) => {
    const row = await trx
      .selectFrom('scheduling_occupancy')
      .selectAll()
      .where('occupancy_id', '=', occBin)
      .forUpdate()
      .executeTakeFirst();

    if (!row) throw notFound();
    if (row.released_at !== null || (row.expires_at && new Date(row.expires_at).getTime() <= now.getTime())) {
      throw new SlotTakenError('scheduling.hold_expired', 410);
    }
    if (row.kind !== 'hold' || Boolean(Number(row.extended))) {
      throw new SlotTakenError('scheduling.hold_extension_not_allowed', 409);
    }

    const newExpiresAt = new Date(new Date(row.created_at).getTime() + MAX_HOLD_TOTAL_MS);
    await trx
      .updateTable('scheduling_occupancy')
      .set({ expires_at: newExpiresAt, extended: true })
      .where((eb) => eb.or([eb('occupancy_id', '=', occBin), eb('parent_occupancy_id', '=', occBin)]))
      .execute();

    const updated = await trx
      .selectFrom('scheduling_occupancy')
      .selectAll()
      .where('occupancy_id', '=', occBin)
      .executeTakeFirstOrThrow();

    await enqueueSchedulingEvent(
      trx,
      'scheduling.hold.extended.v1',
      {
        occupancy_id: input.occupancyId,
        parent_occupancy_id: null,
        professional_id: binToUuid(updated.professional_id),
        person_id: updated.person_id ? binToUuid(updated.person_id) : null,
        branch_id: binToUuid(updated.branch_id),
        resource_id: updated.resource_id ? binToUuid(updated.resource_id) : null,
        protected_start: new Date(updated.protected_start).toISOString(),
        protected_end: new Date(updated.protected_end).toISOString(),
        origin: updated.origin,
        appointment_id: null,
        reason: null,
      },
      { tenantId: input.tenantId, actorType: 'system', actorId: 'scheduling-engine', correlationId: input.correlationId },
    );

    const children = await trx
      .selectFrom('scheduling_occupancy')
      .selectAll()
      .where('parent_occupancy_id', '=', occBin)
      .orderBy('step_index')
      .execute();
    return rowToView(updated, children);
  };
  return deps.trx ? run(deps.trx) : deps.tenant.transaction().execute(run);
}

/**
 * Converte hold → definitive na mesma linha e transação sem abrir brecha de concorrência (T031; REQ-AGD-034).
 * Se o hold já expirou no instante da confirmação, libera-o (se ainda preso) e devolve 409 com alternativas
 * caso outro tenha tomado o horário, ou 410 `scheduling.hold_expired` se estiver vago.
 */
export async function confirmOccupancy(
  deps: {
    readonly tenant: Kysely<SchedulingTenantDb>;
    readonly trx?: Transaction<SchedulingTenantDb> | undefined;
    readonly projections?: Kysely<SchedulingProjectionsDb> | undefined;
    readonly ports: SchedulingPorts;
    readonly cache?: FreeTimeCache | undefined;
    readonly now?: (() => Date) | undefined;
  },
  input: {
    readonly tenantId: string;
    readonly occupancyId: string;
    readonly appointmentId: string;
    readonly correlationId: string;
  },
): Promise<OccupancyView> {
  if (!/^[0-9a-f-]{36}$/i.test(input.occupancyId)) throw notFound();
  const now = deps.now?.() ?? new Date();
  const occBin = uuidToBin(input.occupancyId);
  const db = deps.trx ?? deps.tenant;

  const initial = await db
    .selectFrom('scheduling_occupancy')
    .selectAll()
    .where('occupancy_id', '=', occBin)
    .executeTakeFirst();
  if (!initial) throw notFound();

  // Idempotência na repetição com o mesmo appointment_id já confirmado
  if (
    initial.kind === 'definitive' &&
    initial.released_at === null &&
    initial.appointment_id &&
    binToUuid(initial.appointment_id) === input.appointmentId
  ) {
    const children = await db
      .selectFrom('scheduling_occupancy')
      .selectAll()
      .where('parent_occupancy_id', '=', occBin)
      .orderBy('step_index')
      .execute();
    return rowToView(initial, children);
  }

  const expiredNow =
    initial.released_at !== null ||
    (initial.kind === 'hold' && initial.expires_at !== null && new Date(initial.expires_at).getTime() <= now.getTime());

  if (expiredNow) {
    // Se ainda não foi liberada pelo job reaper, libera agora antes de decidir 409 vs 410
    if (initial.released_at === null && initial.kind === 'hold') {
      await releaseOccupancy(
        { tenant: deps.tenant, trx: deps.trx, projections: deps.projections, cache: deps.cache, now: deps.now },
        { tenantId: input.tenantId, occupancyId: input.occupancyId, reason: 'expired', eventType: 'scheduling.hold.expired.v1', correlationId: input.correlationId },
      );
    }

    // Verifica se outra ocupação já tomou as células enquanto isso (edge case T030)
    const colliding = await db
      .selectFrom('scheduling_occupancy')
      .select('occupancy_id')
      .where('professional_id', '=', initial.professional_id)
      .where('occupancy_id', '<>', occBin)
      .where('released_at', 'is', null)
      .where('protected_end', '>', initial.protected_start)
      .where('protected_start', '<', initial.protected_end)
      .executeTakeFirst();

    if (colliding) {
      const alts = initial.item_id
        ? await findSlotAlternatives(deps, {
            tenantId: input.tenantId,
            branchId: binToUuid(initial.branch_id),
            itemKind: initial.item_kind,
            itemId: binToUuid(initial.item_id),
            professionalId: binToUuid(initial.professional_id),
            subjectId: initial.subject_id ? binToUuid(initial.subject_id) : null,
            requestedStart: new Date(initial.shown_start),
            mode: 'consumer',
          })
        : [];
      throw new SlotTakenError('scheduling.slot_taken', 409, alts);
    }
    throw new SlotTakenError('scheduling.hold_expired', 410, []);
  }

  const doConfirm = async (trx: Transaction<SchedulingTenantDb>) => {
    const row = await trx
      .selectFrom('scheduling_occupancy')
      .selectAll()
      .where('occupancy_id', '=', occBin)
      .forUpdate()
      .executeTakeFirstOrThrow();

    if (row.released_at !== null || (row.kind === 'hold' && row.expires_at && new Date(row.expires_at).getTime() <= now.getTime())) {
      return null;
    }

    if (row.kind === 'hold' && row.consumer_id) {
      await trx
        .updateTable('scheduling_consumer_hold_counter')
        .set((eb) => ({ active_holds: eb('active_holds', '-', 1), updated_at: now }))
        .where('business_id', '=', row.business_id)
        .where('consumer_id', '=', row.consumer_id)
        .where('active_holds', '>', 0)
        .execute();
    }

    await trx
      .updateTable('scheduling_occupancy')
      .set({
        kind: 'definitive',
        appointment_id: uuidToBin(input.appointmentId),
        confirmed_at: now,
        expires_at: null,
      })
      .where((eb) => eb.or([eb('occupancy_id', '=', occBin), eb('parent_occupancy_id', '=', occBin)]))
      .execute();

    const updated = await trx.selectFrom('scheduling_occupancy').selectAll().where('occupancy_id', '=', occBin).executeTakeFirstOrThrow();
    const children = await trx
      .selectFrom('scheduling_occupancy')
      .selectAll()
      .where('parent_occupancy_id', '=', occBin)
      .orderBy('step_index')
      .execute();

    await enqueueSchedulingEvent(
      trx,
      'scheduling.hold.converted.v1',
      {
        occupancy_id: input.occupancyId,
        parent_occupancy_id: null,
        professional_id: binToUuid(updated.professional_id),
        person_id: updated.person_id ? binToUuid(updated.person_id) : null,
        branch_id: binToUuid(updated.branch_id),
        resource_id: updated.resource_id ? binToUuid(updated.resource_id) : null,
        protected_start: new Date(updated.protected_start).toISOString(),
        protected_end: new Date(updated.protected_end).toISOString(),
        origin: updated.origin,
        appointment_id: input.appointmentId,
        reason: null,
      },
      { tenantId: input.tenantId, actorType: 'system', actorId: 'scheduling-engine', correlationId: input.correlationId },
    );

    return { updated, children };
  };

  const confirmed = deps.trx ? await doConfirm(deps.trx) : await deps.tenant.transaction().execute(doConfirm);

  if (!confirmed) {
    throw new SlotTakenError('scheduling.hold_expired', 410, []);
  }

  if (deps.projections && confirmed.updated.person_id) {
    await syncAndDetectCrossTenantConflict({
      projections: deps.projections,
      tenantDb: deps.tenant,
      tenantId: input.tenantId,
      personId: binToUuid(confirmed.updated.person_id),
      occupancyId: input.occupancyId,
      protectedStart: new Date(confirmed.updated.protected_start),
      protectedEnd: new Date(confirmed.updated.protected_end),
      correlationId: input.correlationId,
    }).catch(() => 0);
  }

  return rowToView(confirmed.updated, confirmed.children);
}

/** Lista ocupações ativas de um profissional em `[from, to)` (REQ-AGD-070). */
export async function listOccupancies(
  tenant: Kysely<SchedulingTenantDb>,
  input: { readonly professionalId: string; readonly from: Date; readonly to: Date },
): Promise<OccupancyView[]> {
  if (!/^[0-9a-f-]{36}$/i.test(input.professionalId)) return [];
  const rows = await tenant
    .selectFrom('scheduling_occupancy')
    .selectAll()
    .where('professional_id', '=', uuidToBin(input.professionalId))
    .where('released_at', 'is', null)
    .where('protected_end', '>', input.from)
    .where('protected_start', '<', input.to)
    .orderBy('protected_start')
    .execute();
  return rows.map((r) => rowToView(r));
}

import { datesBetweenUtc, localDateIsoOf } from '@koovela/domain-time-grid';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Redis } from 'ioredis';
import { sql, type Kysely, type Transaction } from 'kysely';
import { resolveBranchContext } from '../availability/free-slots.ts';
import { rankProfessionalsLeastBusyOnDate } from '../availability/free-time.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { auditAction, type Caller } from '../context.ts';
import { syncAndDetectCrossTenantConflict } from '../cross-tenant/detect.ts';
import type { OccupancyOrigin, SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { enqueueSchedulingEvent } from '../events.ts';
import { SlotTakenError } from '../http/problem.ts';
import {
  holdCreatedTotal,
  occupancyConflictTotal,
  occupancyWriteDurationMs,
  outsideHoursTotal,
  slotTakenAfterDisplayTotal,
} from '../metrics.ts';
import { findSlotAlternatives } from './alternatives.ts';
import { planComboOccupancy, planSingleServiceOccupancy, type PlannedOccupancy } from './combo.ts';
import { acquireDistributedLocks, type LockTarget } from './lock.ts';
import { validateWorkAndTimeOff } from './override.ts';

export const HOLD_DURATION_MS = 10 * 60_000;
export const MAX_HOLD_TOTAL_MS = 30 * 60_000;
export const MAX_ACTIVE_HOLDS_PER_CONSUMER = 2;

export interface OccupancyView {
  readonly occupancy_id: string;
  readonly parent_occupancy_id: string | null;
  readonly kind: 'hold' | 'definitive';
  readonly branch_id: string;
  readonly professional_id: string;
  readonly resource_id: string | null;
  readonly shown_start: string;
  readonly shown_end: string;
  readonly protected_start: string;
  readonly protected_end: string;
  readonly expires_at: string | null;
  readonly extended: boolean;
  readonly origin: string;
  readonly appointment_id: string | null;
  readonly duration_rule_version_id: string | null;
  readonly override_reason: string | null;
  readonly released_at: string | null;
  readonly steps?: readonly {
    readonly step_index: number;
    readonly occupancy_id: string;
    readonly professional_id: string;
    readonly shown_start: string;
    readonly shown_end: string;
    readonly protected_start: string;
    readonly protected_end: string;
  }[];
}

export interface CreateOccupancyInput {
  readonly tenantId: string;
  readonly branch_id: string;
  readonly item_kind: 'service' | 'combo';
  readonly item_id: string;
  readonly service_version_id?: string | undefined;
  readonly professional_id?: string | null | undefined;
  readonly resource_id?: string | null | undefined;
  readonly start: string;
  readonly origin: OccupancyOrigin;
  readonly consumer_id?: string | null | undefined;
  readonly subject_id?: string | null | undefined;
  readonly kind: 'hold' | 'definitive';
  readonly appointment_id?: string | null | undefined;
  readonly override?: { readonly reason: string } | undefined;
  readonly caller?: Caller | undefined;
  readonly correlationId: string;
}

export interface WriteOccupancyDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly trx?: Transaction<SchedulingTenantDb> | undefined;
  readonly projections?: Kysely<SchedulingProjectionsDb> | undefined;
  readonly ports: SchedulingPorts;
  readonly getRedis: () => Promise<Redis | null>;
  readonly cache?: FreeTimeCache | undefined;
  readonly now?: (() => Date) | undefined;
  /** Apenas em testes de falha injetada (T034 / SC-008). */
  readonly failAfterStepIndex?: number | undefined;
}

export function isMysqlDuplicateError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { errno?: number; code?: string; cause?: unknown };
  if (e.errno === 1062 || e.code === 'ER_DUP_ENTRY' || e.errno === 1213 || e.code === 'ER_LOCK_DEADLOCK') return true;
  return e.cause ? isMysqlDuplicateError(e.cause) : false;
}

/**
 * Escrita atômica e protegida por lock distribuído + PK das células no MySQL (T023/T031/T035/T050):
 * nunca produz duas ocupações sobrepostas para o mesmo profissional ou recurso.
 */
export async function createOccupancy(deps: WriteOccupancyDeps, input: CreateOccupancyInput): Promise<OccupancyView> {
  const startedAt = performance.now();
  try {
    const now = deps.now?.() ?? new Date();
    const startDate = new Date(input.start);
    if (Number.isNaN(startDate.getTime())) throw new AppError('platform.validation_failed', 422);

    const tenantState = await deps.ports.tenancy.getTenantState({ tenantId: input.tenantId });
    if (tenantState !== null && tenantState !== 'active') {
      throw new AppError('scheduling.tenant_inactive', 409);
    }

    const branchCtx = await resolveBranchContext(deps.ports, input.tenantId, input.branch_id);
    if (!branchCtx) throw new AppError('platform.not_found', 404);
    const timezone = branchCtx.branch.timezone || 'America/Sao_Paulo';
    const businessId = branchCtx.business.business_id;

    const eligible = await deps.ports.workforce.listEligibleProfessionals({
      tenantId: input.tenantId,
      branchId: input.branch_id,
      itemKind: input.item_kind,
      itemId: input.item_id,
    });

    let orderedPros = input.professional_id
      ? eligible.filter((p) => p.professional_id === input.professional_id)
      : eligible;

    if (orderedPros.length === 0) {
      throw new AppError('scheduling.professional_ineligible', 409);
    }

    if (!input.professional_id && orderedPros.length > 1) {
      const dateIso = localDateIsoOf(startDate, timezone);
      const ranked = await rankProfessionalsLeastBusyOnDate(
        deps.tenant,
        orderedPros.map((p) => p.professional_id),
        dateIso,
        timezone,
      );
      const byId = new Map(orderedPros.map((p) => [p.professional_id, p]));
      orderedPros = ranked.map((id) => byId.get(id)!).filter(Boolean);
    }

    const serviceVer =
      input.item_kind === 'service'
        ? await deps.ports.catalog.getServiceVersionAt({ tenantId: input.tenantId, serviceId: input.item_id, branchId: input.branch_id, at: startDate })
        : null;
    const comboPlan =
      input.item_kind === 'combo'
        ? await deps.ports.catalog.getComboPlan({ tenantId: input.tenantId, comboId: input.item_id, branchId: input.branch_id, at: startDate })
        : null;

    if (input.item_kind === 'service' && !serviceVer) throw new AppError('platform.not_found', 404);
    if (input.item_kind === 'combo' && !comboPlan) throw new AppError('platform.not_found', 404);

    let lastConflictError: SlotTakenError | undefined;

    for (const candidate of orderedPros) {
      let durationRuleVersionId: string | null = null;
      let planned: PlannedOccupancy;

      if (serviceVer) {
        const baseDur = candidate.duration_min ?? serviceVer.duration_min;
        const resolved = input.subject_id
          ? await deps.ports.subjectDuration.resolveDuration({
              tenantId: input.tenantId,
              itemId: input.item_id,
              subjectId: input.subject_id,
              baseDurationMin: baseDur,
            })
          : { durationMin: baseDur, durationRuleVersionId: null };
        durationRuleVersionId = resolved.durationRuleVersionId;
        planned = planSingleServiceOccupancy({
          start: startDate,
          service: serviceVer,
          durationMin: resolved.durationMin,
          professionalId: candidate.professional_id,
          resourceId: input.resource_id ?? null,
        });
      } else {
        planned = planComboOccupancy({
          start: startDate,
          plan: comboPlan!,
          primaryProfessionalId: candidate.professional_id,
          resourceId: input.resource_id ?? null,
        });
      }

      const workCheck = await validateWorkAndTimeOff(deps.ports.workforce, {
        tenantId: input.tenantId,
        branchId: input.branch_id,
        steps: planned.steps.map((s) => ({
          professionalId: s.professionalId,
          protectedStart: s.protectedStart,
          protectedEnd: s.protectedEnd,
        })),
        override: input.override,
      });

      const lockTargets: LockTarget[] = [];
      for (const s of planned.steps) {
        lockTargets.push({ kind: 'prof', id: s.professionalId, start: s.protectedStart, end: s.protectedEnd });
        if (s.resourceId) {
          lockTargets.push({ kind: 'res', id: s.resourceId, start: s.protectedStart, end: s.protectedEnd });
        }
      }

      const lock = await acquireDistributedLocks(deps.getRedis, input.tenantId, timezone, lockTargets);
      try {
        const parentId = newId();
        const expiresAt = input.kind === 'hold' ? new Date(now.getTime() + HOLD_DURATION_MS) : null;
        const stepIds = planned.steps.map(() => newId());

        const runTx = async (fn: (trx: Transaction<SchedulingTenantDb>) => Promise<void>) => {
          if (!deps.trx) return deps.tenant.transaction().execute(fn);
          const sp = `sp_${parentId.replace(/-/g, '')}`;
          await sql.raw(`SAVEPOINT ${sp}`).execute(deps.trx);
          try {
            await fn(deps.trx);
            await sql.raw(`RELEASE SAVEPOINT ${sp}`).execute(deps.trx);
          } catch (e) {
            await sql.raw(`ROLLBACK TO SAVEPOINT ${sp}`).execute(deps.trx).catch(() => undefined);
            throw e;
          }
        };

        await runTx(async (trx) => {
          // Limite de 2 holds ativos por consumidor e negócio (research R4)
          if (input.kind === 'hold' && input.consumer_id) {
            const bizBin = uuidToBin(businessId);
            const consBin = uuidToBin(input.consumer_id);
            await trx
              .insertInto('scheduling_consumer_hold_counter')
              .values({ business_id: bizBin, consumer_id: consBin, active_holds: 0 })
              // O upsert já pega a trava exclusiva: dois pedidos da mesma pessoa esperam em vez de dar deadlock.
              .onDuplicateKeyUpdate({ consumer_id: consBin })
              .execute();

            const counter = await trx
              .selectFrom('scheduling_consumer_hold_counter')
              .select(['active_holds'])
              .where('business_id', '=', bizBin)
              .where('consumer_id', '=', consBin)
              .forUpdate()
              .executeTakeFirst();

            const current = Number(counter?.active_holds ?? 0);
            if (current >= MAX_ACTIVE_HOLDS_PER_CONSUMER) {
              throw new SlotTakenError('scheduling.hold_limit_reached', 409, []);
            }
            await trx
              .updateTable('scheduling_consumer_hold_counter')
              .set({ active_holds: current + 1, updated_at: now })
              .where('business_id', '=', bizBin)
              .where('consumer_id', '=', consBin)
              .execute();
          }

          if (planned.isCombo) {
            await trx
              .insertInto('scheduling_occupancy')
              .values({
                occupancy_id: uuidToBin(parentId),
                parent_occupancy_id: null,
                business_id: uuidToBin(businessId),
                branch_id: uuidToBin(input.branch_id),
                professional_id: uuidToBin(candidate.professional_id),
                person_id: candidate.person_id ? uuidToBin(candidate.person_id) : null,
                resource_id: input.resource_id ? uuidToBin(input.resource_id) : null,
                item_kind: 'combo',
                item_id: uuidToBin(input.item_id),
                service_version_id: input.service_version_id ? uuidToBin(input.service_version_id) : uuidToBin(comboPlan!.combo_version_id),
                subject_id: input.subject_id ? uuidToBin(input.subject_id) : null,
                duration_rule_version_id: durationRuleVersionId ? uuidToBin(durationRuleVersionId) : null,
                protected_start: planned.protectedStart,
                protected_end: planned.protectedEnd,
                shown_start: planned.shownStart,
                shown_end: planned.shownEnd,
                kind: input.kind,
                expires_at: expiresAt,
                extended: false,
                origin: input.origin,
                appointment_id: input.appointment_id ? uuidToBin(input.appointment_id) : null,
                step_index: null,
                consumer_id: input.consumer_id ? uuidToBin(input.consumer_id) : null,
                override_reason: input.override?.reason ?? null,
                created_by: input.caller?.accountId ? uuidToBin(input.caller.accountId) : null,
                capacity_unit: 1,
                granularity: 'cells',
                created_at: now,
                confirmed_at: input.kind === 'definitive' ? now : null,
                released_at: null,
                release_reason: null,
              })
              .execute();
          }

          for (let idx = 0; idx < planned.steps.length; idx += 1) {
            const st = planned.steps[idx]!;
            const occId = planned.isCombo ? stepIds[idx]! : parentId;

            await trx
              .insertInto('scheduling_occupancy')
              .values({
                occupancy_id: uuidToBin(occId),
                parent_occupancy_id: planned.isCombo ? uuidToBin(parentId) : null,
                business_id: uuidToBin(businessId),
                branch_id: uuidToBin(input.branch_id),
                professional_id: uuidToBin(st.professionalId),
                person_id: candidate.person_id ? uuidToBin(candidate.person_id) : null,
                resource_id: st.resourceId ? uuidToBin(st.resourceId) : null,
                item_kind: input.item_kind,
                item_id: uuidToBin(input.item_id),
                service_version_id: uuidToBin(st.serviceVersionId),
                subject_id: input.subject_id ? uuidToBin(input.subject_id) : null,
                duration_rule_version_id: durationRuleVersionId ? uuidToBin(durationRuleVersionId) : null,
                protected_start: st.protectedStart,
                protected_end: st.protectedEnd,
                shown_start: st.shownStart,
                shown_end: st.shownEnd,
                kind: input.kind,
                expires_at: expiresAt,
                extended: false,
                origin: input.origin,
                appointment_id: input.appointment_id ? uuidToBin(input.appointment_id) : null,
                step_index: planned.isCombo ? st.stepIndex : null,
                consumer_id: !planned.isCombo && input.consumer_id ? uuidToBin(input.consumer_id) : null,
                override_reason: input.override?.reason ?? null,
                created_by: input.caller?.accountId ? uuidToBin(input.caller.accountId) : null,
                capacity_unit: 1,
                granularity: 'cells',
                created_at: now,
                confirmed_at: input.kind === 'definitive' ? now : null,
                released_at: null,
                release_reason: null,
              })
              .execute();

            // Células de 5 min com PK `(professional_id, cell_start)` (a garantia contra reserva dupla)
            if (st.cells.length > 0) {
              await trx
                .insertInto('scheduling_occupancy_cell')
                .values(
                  st.cells.map((cellStart) => ({
                    professional_id: uuidToBin(st.professionalId),
                    cell_start: cellStart,
                    occupancy_id: uuidToBin(occId),
                  })),
                )
                .execute();
            }

            // Células irmãs para recurso compartilhado opcional (C2 / T050)
            if (st.resourceId && st.cells.length > 0) {
              await trx
                .insertInto('scheduling_resource_cell')
                .values(
                  st.cells.map((cellStart) => ({
                    resource_id: uuidToBin(st.resourceId!),
                    cell_start: cellStart,
                    occupancy_id: uuidToBin(occId),
                  })),
                )
                .execute();
            }

            if (deps.failAfterStepIndex !== undefined && st.stepIndex === deps.failAfterStepIndex) {
              throw new Error('injected_step_failure');
            }
          }

          await enqueueSchedulingEvent(
            trx,
            input.kind === 'hold' ? 'scheduling.hold.created.v1' : 'scheduling.occupation.created.v1',
            {
              occupancy_id: parentId,
              parent_occupancy_id: null,
              professional_id: candidate.professional_id,
              person_id: candidate.person_id ?? null,
              branch_id: input.branch_id,
              resource_id: input.resource_id ?? null,
              protected_start: planned.protectedStart.toISOString(),
              protected_end: planned.protectedEnd.toISOString(),
              origin: input.origin,
              appointment_id: input.appointment_id ?? null,
              reason: null,
            },
            {
              tenantId: input.tenantId,
              actorType: input.caller ? 'user' : 'system',
              actorId: input.caller?.accountId ?? 'scheduling-engine',
              correlationId: input.correlationId,
            },
          );

          await enqueueSchedulingEvent(
            trx,
            'scheduling.availability.invalidated.v1',
            {
              professional_id: candidate.professional_id,
              branch_id: input.branch_id,
              from: planned.protectedStart.toISOString(),
              to: planned.protectedEnd.toISOString(),
            },
            {
              tenantId: input.tenantId,
              actorType: 'system',
              actorId: 'scheduling-engine',
              correlationId: input.correlationId,
            },
          );

          if (workCheck.isOverride && input.caller) {
            await auditAction(trx, input.caller, {
              action: 'scheduling.override',
              target: { type: 'occupancy', id: parentId },
              justification: input.override!.reason,
              details: {
                branch_id: input.branch_id,
                professional_id: candidate.professional_id,
                protected_start: planned.protectedStart.toISOString(),
                protected_end: planned.protectedEnd.toISOString(),
                outside_hours: workCheck.outsideHours,
              },
            });
          }
        });

        if (workCheck.isOverride) {
          outsideHoursTotal.add(1, { branch_id: input.branch_id });
        }
        if (input.kind === 'hold') {
          holdCreatedTotal.add(1, { origin: input.origin });
        }

        // Atualiza índice cross-tenant em ocupações definitivas e publica conflito sem bloquear (C6 / T051)
        if (input.kind === 'definitive' && deps.projections && candidate.person_id) {
          await syncAndDetectCrossTenantConflict({
            projections: deps.projections,
            tenantDb: deps.tenant,
            tenantId: input.tenantId,
            personId: candidate.person_id,
            occupancyId: parentId,
            protectedStart: planned.protectedStart,
            protectedEnd: planned.protectedEnd,
            correlationId: input.correlationId,
          }).catch(() => 0);
        }

        // Invalidação imediata no Redis (complementada pelos consumidores no workers)
        if (deps.cache) {
          for (const st of planned.steps) {
            const dates = datesBetweenUtc(st.protectedStart, st.protectedEnd, timezone);
            await deps.cache.invalidateDates(input.tenantId, input.branch_id, st.professionalId, dates);
          }
        }

        return {
          occupancy_id: parentId,
          parent_occupancy_id: null,
          kind: input.kind,
          branch_id: input.branch_id,
          professional_id: candidate.professional_id,
          resource_id: input.resource_id ?? null,
          shown_start: planned.shownStart.toISOString(),
          shown_end: planned.shownEnd.toISOString(),
          protected_start: planned.protectedStart.toISOString(),
          protected_end: planned.protectedEnd.toISOString(),
          expires_at: expiresAt ? expiresAt.toISOString() : null,
          extended: false,
          origin: input.origin,
          appointment_id: input.appointment_id ?? null,
          duration_rule_version_id: durationRuleVersionId,
          override_reason: input.override?.reason ?? null,
          released_at: null,
          ...(planned.isCombo
            ? {
                steps: planned.steps.map((s, idx) => ({
                  step_index: s.stepIndex,
                  occupancy_id: stepIds[idx]!,
                  professional_id: s.professionalId,
                  shown_start: s.shownStart.toISOString(),
                  shown_end: s.shownEnd.toISOString(),
                  protected_start: s.protectedStart.toISOString(),
                  protected_end: s.protectedEnd.toISOString(),
                })),
              }
            : {}),
        };
      } catch (err) {
        if (err instanceof SlotTakenError) {
          throw err;
        }
        if (isMysqlDuplicateError(err)) {
          occupancyConflictTotal.add(1, { origin: input.origin });
          slotTakenAfterDisplayTotal.add(1, { branch_id: input.branch_id });

          await enqueueSchedulingEvent(
            deps.tenant,
            'scheduling.occupation.conflict_rejected.v1',
            {
              branch_id: input.branch_id,
              professional_id: candidate.professional_id,
              resource_id: input.resource_id ?? null,
              protected_start: planned.protectedStart.toISOString(),
              protected_end: planned.protectedEnd.toISOString(),
              origin: input.origin,
            },
            { tenantId: input.tenantId, actorType: 'system', actorId: 'scheduling-engine', correlationId: input.correlationId },
          ).catch(() => undefined);

          const alternatives = await findSlotAlternatives(deps, {
            tenantId: input.tenantId,
            branchId: input.branch_id,
            itemKind: input.item_kind,
            itemId: input.item_id,
            professionalId: candidate.professional_id,
            subjectId: input.subject_id,
            requestedStart: startDate,
            mode: input.origin === 'staff_panel' || input.origin === 'pro_app' ? 'staff' : 'consumer',
          });
          lastConflictError = new SlotTakenError('scheduling.slot_taken', 409, alternatives);
          // Se o chamador pediu "qualquer profissional", tenta o próximo candidato livre (REQ-AGD-004 / T014)
          if (!input.professional_id) continue;
          throw lastConflictError;
        }
        throw err;
      } finally {
        await lock.release();
      }
    }

    if (lastConflictError) throw lastConflictError;
    throw new SlotTakenError('scheduling.slot_taken', 409, []);
  } finally {
    occupancyWriteDurationMs.record(performance.now() - startedAt, { kind: input.kind });
  }
}

export const toUuid = binToUuid;

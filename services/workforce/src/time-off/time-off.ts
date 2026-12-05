import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { auditAction, forbidden, isManager, isOwner, notFound, publishEvent, reachesBranch, type Caller } from '../context.ts';
import type { TimeOffKind, TimeOffState, WorkforceTenantDb } from '../db.ts';
import type { WorkforcePorts } from '../ports.ts';

/**
 * Folgas, bloqueios e férias (US3; REQ-EQP-030..033):
 * - Colaborador solicita (`requested`); Gerente/Proprietário lança direto (`direct`) ou decide.
 * - Motivo (`reason`, `decision_reason`) visível apenas ao próprio colaborador, Gerente e Proprietário;
 *   Recepção e consumidor nunca veem motivo, e eventos de saída não incluem motivo (zero PII).
 * - Decisão nunca cancela agendamentos automaticamente (retorna apenas contagem de afetados).
 */
export interface TimeOffDeps {
  readonly tenant: Kysely<WorkforceTenantDb>;
  readonly ports: WorkforcePorts;
  readonly now?: (() => Date) | undefined;
}

export interface TimeOffView {
  readonly time_off_id: string;
  readonly professional_id: string;
  readonly display_name?: string;
  readonly starts_at: string;
  readonly ends_at: string;
  readonly all_day: boolean;
  readonly kind: TimeOffKind;
  readonly reason: string | null;
  readonly decision_reason: string | null;
  readonly state: TimeOffState;
  readonly affected_appointments: number | null;
}

async function resolveCallerProId(deps: TimeOffDeps, c: Caller): Promise<string | null> {
  const pid = c.personId ?? (await deps.ports.identity.resolvePersonId?.({ accountId: c.accountId, tenantId: c.tenantId }));
  const candidate = pid ?? c.accountId;
  const row = await deps.tenant
    .selectFrom('workforce_professional')
    .select('professional_id')
    .where('person_id', '=', uuidToBin(candidate))
    .where('state', '=', 'active')
    .executeTakeFirst();
  return row ? binToUuid(row.professional_id) : null;
}

function canSeeReason(c: Caller, proPersonId: Buffer | null, callerPersonId: string | null): boolean {
  if (isOwner(c) || isManager(c)) return true;
  if (!proPersonId || !callerPersonId) return false;
  return binToUuid(proPersonId) === callerPersonId;
}

export async function listTimeOff(
  deps: TimeOffDeps,
  c: Caller,
  opts: {
    readonly professionalId?: string | undefined;
    readonly branchId?: string | undefined;
    readonly state?: TimeOffState | undefined;
    readonly from?: string | undefined;
    readonly to?: string | undefined;
  } = {},
): Promise<TimeOffView[]> {
  if (opts.branchId && !reachesBranch(c, opts.branchId)) throw notFound();
  let q = deps.tenant.selectFrom('workforce_time_off').selectAll().orderBy('starts_at', 'desc');
  if (opts.professionalId) q = q.where('professional_id', '=', uuidToBin(opts.professionalId));
  if (opts.state) q = q.where('state', '=', opts.state);
  if (opts.from) q = q.where('ends_at', '>=', new Date(opts.from));
  if (opts.to) q = q.where('starts_at', '<=', new Date(opts.to));
  const rows = await q.execute();
  if (rows.length === 0) return [];

  const proIds = [...new Set(rows.map((r) => r.professional_id))];
  const pros = await deps.tenant.selectFrom('workforce_professional').select(['professional_id', 'person_id', 'display_name']).where('professional_id', 'in', proIds).execute();
  const proMap = new Map(pros.map((p) => [binToUuid(p.professional_id), p]));
  const brRows = await deps.tenant.selectFrom('workforce_professional_branch').selectAll().where('professional_id', 'in', proIds).execute();
  const callerPerson = c.personId ?? (await deps.ports.identity.resolvePersonId?.({ accountId: c.accountId, tenantId: c.tenantId })) ?? c.accountId;

  const out: TimeOffView[] = [];
  for (const r of rows) {
    const pid = binToUuid(r.professional_id);
    const branchIds = brRows.filter((b) => b.professional_id.equals(r.professional_id)).map((b) => binToUuid(b.branch_id));
    if (c.branchScope !== null && !branchIds.some((bid) => reachesBranch(c, bid))) continue;
    if (opts.branchId && !branchIds.includes(opts.branchId)) continue;
    const pro = proMap.get(pid);
    const allowReason = canSeeReason(c, pro?.person_id ?? null, callerPerson);
    out.push({
      time_off_id: binToUuid(r.time_off_id),
      professional_id: pid,
      ...(pro ? { display_name: pro.display_name } : {}),
      starts_at: new Date(r.starts_at).toISOString(),
      ends_at: new Date(r.ends_at).toISOString(),
      all_day: Boolean(Number(r.all_day)),
      kind: r.kind,
      reason: allowReason ? r.reason : null,
      decision_reason: allowReason ? r.decision_reason : null,
      state: r.state,
      affected_appointments: null,
    });
  }
  return out;
}

export async function createTimeOff(
  deps: TimeOffDeps,
  c: Caller,
  input: {
    readonly professional_id?: string | undefined;
    readonly starts_at: string;
    readonly ends_at: string;
    readonly all_day?: boolean | undefined;
    readonly kind: TimeOffKind;
    readonly reason?: string | undefined;
  },
): Promise<TimeOffView> {
  const startsAt = new Date(input.starts_at);
  const endsAt = new Date(input.ends_at);
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= startsAt.getTime()) {
    throw new AppError('workforce.time_off_invalid', 422);
  }

  const managerOrOwner = isOwner(c) || isManager(c);
  let targetProId = input.professional_id;
  if (!managerOrOwner) {
    const ownPro = await resolveCallerProId(deps, c);
    if (!ownPro) throw forbidden();
    if (targetProId && targetProId !== ownPro) throw forbidden();
    targetProId = ownPro;
  }
  if (!targetProId) throw new AppError('platform.validation', 422);

  const proBin = uuidToBin(targetProId);
  const pro = await deps.tenant.selectFrom('workforce_professional').selectAll().where('professional_id', '=', proBin).where('state', '=', 'active').executeTakeFirst();
  if (!pro) throw notFound();
  const branches = await deps.tenant.selectFrom('workforce_professional_branch').select('branch_id').where('professional_id', '=', proBin).execute();
  const branchIds = branches.map((b) => binToUuid(b.branch_id));
  if (c.branchScope !== null && !branchIds.some((bid) => reachesBranch(c, bid))) throw notFound();

  const state: TimeOffState = managerOrOwner ? 'direct' : 'requested';
  const affected = await deps.ports.appointments.countFutureForProfessional({
    tenantId: c.tenantId,
    professionalId: targetProId,
    fromUtc: startsAt,
    toUtc: endsAt,
  });

  const timeOffId = newId();
  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .insertInto('workforce_time_off')
      .values({
        time_off_id: uuidToBin(timeOffId),
        professional_id: proBin,
        starts_at: startsAt,
        ends_at: endsAt,
        all_day: Boolean(input.all_day),
        kind: input.kind,
        reason: input.reason?.trim() ?? null,
        decision_reason: null,
        state,
        requested_by: uuidToBin(c.accountId),
        decided_by: managerOrOwner ? uuidToBin(c.accountId) : null,
        decided_at: managerOrOwner ? (deps.now?.() ?? new Date()) : null,
      })
      .execute();

    if (state === 'direct') {
      await publishEvent(
        trx,
        'workforce.availability.changed.v1',
        {
          professional_id: targetProId,
          branch_id: branchIds[0] ?? null,
          from: startsAt.toISOString(),
          to: endsAt.toISOString(),
          cause: input.kind === 'block' ? 'block' : 'time_off',
        },
        c,
      );
    }
  });

  return {
    time_off_id: timeOffId,
    professional_id: targetProId,
    display_name: pro.display_name,
    starts_at: startsAt.toISOString(),
    ends_at: endsAt.toISOString(),
    all_day: Boolean(input.all_day),
    kind: input.kind,
    reason: input.reason?.trim() ?? null,
    decision_reason: null,
    state,
    affected_appointments: affected,
  };
}

export async function decideTimeOff(
  deps: TimeOffDeps,
  c: Caller,
  timeOffId: string,
  input: { readonly decision: 'approve' | 'reject'; readonly reason?: string | undefined },
): Promise<TimeOffView> {
  if (!isOwner(c) && !isManager(c)) throw forbidden();
  if (!/^[0-9a-f-]{36}$/i.test(timeOffId)) throw notFound();
  const idBin = uuidToBin(timeOffId);
  const row = await deps.tenant.selectFrom('workforce_time_off').selectAll().where('time_off_id', '=', idBin).executeTakeFirst();
  if (!row) throw notFound();

  const branches = await deps.tenant.selectFrom('workforce_professional_branch').select('branch_id').where('professional_id', '=', row.professional_id).execute();
  const branchIds = branches.map((b) => binToUuid(b.branch_id));
  if (c.branchScope !== null && !branchIds.some((bid) => reachesBranch(c, bid))) throw notFound();

  if (row.state !== 'requested') throw new AppError('workforce.invalid_state', 409);

  const proId = binToUuid(row.professional_id);
  const nextState: TimeOffState = input.decision === 'approve' ? 'approved' : 'rejected';
  const now = deps.now?.() ?? new Date();
  const affected =
    nextState === 'approved'
      ? await deps.ports.appointments.countFutureForProfessional({
          tenantId: c.tenantId,
          professionalId: proId,
          fromUtc: new Date(row.starts_at),
          toUtc: new Date(row.ends_at),
        })
      : null;

  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .updateTable('workforce_time_off')
      .set({
        state: nextState,
        decision_reason: input.reason?.trim() ?? null,
        decided_by: uuidToBin(c.accountId),
        decided_at: now,
        updated_at: now,
      })
      .where('time_off_id', '=', idBin)
      .execute();

    // Nunca inclui `reason` no evento (zero PII / motivo privado)
    await publishEvent(
      trx,
      'workforce.time_off.decided.v1',
      {
        time_off_id: timeOffId,
        professional_id: proId,
        state: nextState,
        starts_at: new Date(row.starts_at).toISOString(),
        ends_at: new Date(row.ends_at).toISOString(),
      },
      c,
    );
    if (nextState === 'approved') {
      await publishEvent(
        trx,
        'workforce.availability.changed.v1',
        {
          professional_id: proId,
          branch_id: branchIds[0] ?? null,
          from: new Date(row.starts_at).toISOString(),
          to: new Date(row.ends_at).toISOString(),
          cause: 'time_off',
        },
        c,
      );
    }
    await auditAction(trx, c, {
      action: 'workforce.time_off.decide',
      target: { type: 'time_off', id: timeOffId },
      details: { decision: input.decision },
    });
  });

  return {
    time_off_id: timeOffId,
    professional_id: proId,
    starts_at: new Date(row.starts_at).toISOString(),
    ends_at: new Date(row.ends_at).toISOString(),
    all_day: Boolean(Number(row.all_day)),
    kind: row.kind,
    reason: row.reason,
    decision_reason: input.reason?.trim() ?? null,
    state: nextState,
    affected_appointments: affected,
  };
}

export async function cancelTimeOff(deps: TimeOffDeps, c: Caller, timeOffId: string): Promise<TimeOffView> {
  if (!/^[0-9a-f-]{36}$/i.test(timeOffId)) throw notFound();
  const idBin = uuidToBin(timeOffId);
  const row = await deps.tenant.selectFrom('workforce_time_off').selectAll().where('time_off_id', '=', idBin).executeTakeFirst();
  if (!row) throw notFound();

  const proId = binToUuid(row.professional_id);
  const branches = await deps.tenant.selectFrom('workforce_professional_branch').select('branch_id').where('professional_id', '=', row.professional_id).execute();
  const branchIds = branches.map((b) => binToUuid(b.branch_id));

  if (!isOwner(c) && !isManager(c)) {
    const ownPro = await resolveCallerProId(deps, c);
    if (!ownPro || ownPro !== proId) throw forbidden();
  } else if (c.branchScope !== null && !branchIds.some((bid) => reachesBranch(c, bid))) {
    throw notFound();
  }

  if (row.state === 'canceled' || row.state === 'rejected' || row.state === 'expired') {
    throw new AppError('workforce.invalid_state', 409);
  }

  const now = deps.now?.() ?? new Date();
  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .updateTable('workforce_time_off')
      .set({ state: 'canceled', updated_at: now })
      .where('time_off_id', '=', idBin)
      .execute();

    if (row.state === 'approved' || row.state === 'direct') {
      await publishEvent(
        trx,
        'workforce.availability.changed.v1',
        {
          professional_id: proId,
          branch_id: branchIds[0] ?? null,
          from: new Date(row.starts_at).toISOString(),
          to: new Date(row.ends_at).toISOString(),
          cause: row.kind === 'block' ? 'block' : 'time_off',
        },
        c,
      );
    }
  });

  return {
    time_off_id: timeOffId,
    professional_id: proId,
    starts_at: new Date(row.starts_at).toISOString(),
    ends_at: new Date(row.ends_at).toISOString(),
    all_day: Boolean(Number(row.all_day)),
    kind: row.kind,
    reason: row.reason,
    decision_reason: row.decision_reason,
    state: 'canceled',
    affected_appointments: null,
  };
}

/** Job periódico (T063): vence pedidos `requested` cuja data de início já chegou (`expired`). */
export async function expirePendingTimeOff(tenant: Kysely<WorkforceTenantDb>, tenantId: string, now = new Date()): Promise<number> {
  const due = await tenant
    .selectFrom('workforce_time_off')
    .selectAll()
    .where('state', '=', 'requested')
    .where('starts_at', '<=', now)
    .execute();
  if (due.length === 0) return 0;

  await tenant.transaction().execute(async (trx) => {
    for (const row of due) {
      const id = binToUuid(row.time_off_id);
      const proId = binToUuid(row.professional_id);
      await trx.updateTable('workforce_time_off').set({ state: 'expired', updated_at: now }).where('time_off_id', '=', row.time_off_id).execute();
      await publishEvent(
        trx,
        'workforce.time_off.decided.v1',
        {
          time_off_id: id,
          professional_id: proId,
          state: 'expired',
          starts_at: new Date(row.starts_at).toISOString(),
          ends_at: new Date(row.ends_at).toISOString(),
        },
        { tenantId, correlationId: newId() },
      );
    }
  });
  return due.length;
}

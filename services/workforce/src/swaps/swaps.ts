import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { auditAction, forbidden, isManager, isOwner, notFound, publishEvent, reachesBranch, type Caller } from '../context.ts';
import type { SwapState, WorkforceTenantDb } from '../db.ts';
import type { WorkforcePorts } from '../ports.ts';
import { addDaysIso, localDateTimeToUtc } from '../tz.ts';
import { loadBranchShifts } from './effective-shift.ts';

/**
 * Trocas de turno (US4; REQ-EQP-034..035):
 *   1. Colaborador propõe (`proposed`) com colega ativo da mesma filial.
 *   2. Colega aceita (`peer_accepted`) ou recusa (`rejected`); proponente pode cancelar (`canceled`).
 *   3. Gerente ou Proprietário aprova (`approved`), exigindo zero agendamentos conflitantes nos dois dias.
 */
export interface SwapDeps {
  readonly tenant: Kysely<WorkforceTenantDb>;
  readonly ports: WorkforcePorts;
  readonly now?: (() => Date) | undefined;
}

export interface SwapView {
  readonly swap_id: string;
  readonly branch_id: string;
  readonly proposer_id: string;
  readonly proposer_name?: string | undefined;
  readonly peer_id: string;
  readonly peer_name?: string | undefined;
  readonly date_a: string;
  readonly date_b: string;
  readonly state: SwapState;
}

const dateStr = (d: string | Date): string => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));

async function callerProId(deps: SwapDeps, c: Caller): Promise<string | null> {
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

export async function listSwaps(
  tenant: Kysely<WorkforceTenantDb>,
  c: Caller,
  opts: { readonly branchId?: string | undefined; readonly state?: SwapState | undefined } = {},
): Promise<SwapView[]> {
  if (opts.branchId && !reachesBranch(c, opts.branchId)) throw notFound();
  let q = tenant.selectFrom('workforce_shift_swap').selectAll().orderBy('created_at', 'desc');
  if (opts.branchId) q = q.where('branch_id', '=', uuidToBin(opts.branchId));
  if (opts.state) q = q.where('state', '=', opts.state);
  const rows = (await q.execute()).filter((r) => reachesBranch(c, binToUuid(r.branch_id)));
  if (rows.length === 0) return [];
  const proIds = [...new Set(rows.flatMap((r) => [r.proposer_id, r.peer_id]))];
  const pros = await tenant.selectFrom('workforce_professional').select(['professional_id', 'display_name']).where('professional_id', 'in', proIds).execute();
  const names = new Map(pros.map((p) => [binToUuid(p.professional_id), p.display_name]));
  return rows.map((r) => {
    const proposerId = binToUuid(r.proposer_id);
    const peerId = binToUuid(r.peer_id);
    return {
      swap_id: binToUuid(r.swap_id),
      branch_id: binToUuid(r.branch_id),
      proposer_id: proposerId,
      ...(names.get(proposerId) ? { proposer_name: names.get(proposerId) } : {}),
      peer_id: peerId,
      ...(names.get(peerId) ? { peer_name: names.get(peerId) } : {}),
      date_a: dateStr(r.date_a),
      date_b: dateStr(r.date_b),
      state: r.state,
    };
  });
}

export async function proposeSwap(
  deps: SwapDeps,
  c: Caller,
  input: { readonly branch_id?: string | undefined; readonly peer_id: string; readonly date_a: string; readonly date_b: string },
): Promise<SwapView> {
  const proposerId = await callerProId(deps, c);
  if (!proposerId) throw forbidden();
  if (proposerId === input.peer_id) throw new AppError('workforce.swap_invalid', 422);

  const peer = await deps.tenant
    .selectFrom('workforce_professional')
    .selectAll()
    .where('professional_id', '=', uuidToBin(input.peer_id))
    .where('state', '=', 'active')
    .executeTakeFirst();
  if (!peer) throw notFound();

  const pBranches = (await deps.tenant.selectFrom('workforce_professional_branch').select('branch_id').where('professional_id', '=', uuidToBin(proposerId)).execute()).map((b) => binToUuid(b.branch_id));
  const qBranches = (await deps.tenant.selectFrom('workforce_professional_branch').select('branch_id').where('professional_id', '=', peer.professional_id).execute()).map((b) => binToUuid(b.branch_id));
  const shared = pBranches.filter((b) => qBranches.includes(b));
  const branchId = input.branch_id ?? shared[0];
  if (!branchId || !shared.includes(branchId)) throw new AppError('workforce.swap_different_branch', 422);
  if (!reachesBranch(c, branchId)) throw notFound();

  const swapId = newId();
  await deps.tenant
    .insertInto('workforce_shift_swap')
    .values({
      swap_id: uuidToBin(swapId),
      branch_id: uuidToBin(branchId),
      proposer_id: uuidToBin(proposerId),
      peer_id: peer.professional_id,
      date_a: input.date_a,
      date_b: input.date_b,
      state: 'proposed',
      decision_reason: null,
      decided_by: null,
    })
    .execute();

  return {
    swap_id: swapId,
    branch_id: branchId,
    proposer_id: proposerId,
    peer_id: input.peer_id,
    peer_name: peer.display_name,
    date_a: input.date_a,
    date_b: input.date_b,
    state: 'proposed',
  };
}

/** O turno recebido não pode bater com a escala de quem recebe em outra filial no mesmo dia (D52). */
async function assertFreeInOtherBranches(
  tenant: Kysely<WorkforceTenantDb>,
  input: { readonly branch: Buffer; readonly giver: Buffer; readonly receiver: Buffer; readonly dateIso: string },
): Promise<void> {
  const shiftAt = async (branchId: Buffer, professionalId: Buffer) =>
    (await loadBranchShifts(tenant, { professionalId, branchId, fromDate: input.dateIso, toDate: input.dateIso })).shiftOn(professionalId, input.dateIso);
  const received = await shiftAt(input.branch, input.giver);
  const branches = await tenant.selectFrom('workforce_professional_branch').select('branch_id').where('professional_id', '=', input.receiver).where('branch_id', '<>', input.branch).execute();
  for (const b of branches) {
    const own = await shiftAt(b.branch_id, input.receiver);
    if (own.some((o) => received.some((r) => o.start < r.end && r.start < o.end))) throw new AppError('workforce.schedule_overlap', 409);
  }
}

export async function progressSwap(
  deps: SwapDeps,
  c: Caller,
  swapId: string,
  step: 'accept' | 'approve' | 'reject' | 'cancel',
  reason?: string,
): Promise<SwapView> {
  if (!/^[0-9a-f-]{36}$/i.test(swapId)) throw notFound();
  const s = await deps.tenant.selectFrom('workforce_shift_swap').selectAll().where('swap_id', '=', uuidToBin(swapId)).executeTakeFirst();
  if (!s) throw notFound();
  const branchId = binToUuid(s.branch_id);
  if (!reachesBranch(c, branchId)) throw notFound();

  const proposerId = binToUuid(s.proposer_id);
  const peerId = binToUuid(s.peer_id);
  const myProId = await callerProId(deps, c);
  const managerOrOwner = isOwner(c) || isManager(c);
  const now = deps.now?.() ?? new Date();
  let nextState: SwapState = s.state;

  if (step === 'accept') {
    if (s.state !== 'proposed') throw new AppError('workforce.invalid_state', 409);
    if (!managerOrOwner && myProId !== peerId) throw forbidden();
    nextState = 'peer_accepted';
  } else if (step === 'cancel') {
    if (s.state !== 'proposed' && s.state !== 'peer_accepted') throw new AppError('workforce.invalid_state', 409);
    if (!managerOrOwner && myProId !== proposerId) throw forbidden();
    nextState = 'canceled';
  } else if (step === 'reject') {
    if (s.state !== 'proposed' && s.state !== 'peer_accepted') throw new AppError('workforce.invalid_state', 409);
    if (!managerOrOwner && myProId !== peerId) throw forbidden();
    nextState = 'rejected';
  } else if (step === 'approve') {
    if (!managerOrOwner) throw forbidden();
    if (s.state !== 'peer_accepted') throw new AppError('workforce.invalid_state', 409);
    const dateA = dateStr(s.date_a);
    const dateB = dateStr(s.date_b);
    const [countA, countB] = await Promise.all([
      deps.ports.appointments.countOnDate({ tenantId: c.tenantId, professionalId: proposerId, branchId, dateIso: dateA }),
      deps.ports.appointments.countOnDate({ tenantId: c.tenantId, professionalId: peerId, branchId, dateIso: dateB }),
    ]);
    if ((countA !== null && countA > 0) || (countB !== null && countB > 0)) {
      throw new AppError('workforce.swap_unresolved_appointments', 409);
    }
    await assertFreeInOtherBranches(deps.tenant, { branch: s.branch_id, giver: s.proposer_id, receiver: s.peer_id, dateIso: dateA });
    await assertFreeInOtherBranches(deps.tenant, { branch: s.branch_id, giver: s.peer_id, receiver: s.proposer_id, dateIso: dateB });
    nextState = 'approved';
  }

  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .updateTable('workforce_shift_swap')
      .set({
        state: nextState,
        decision_reason: reason?.trim() ?? null,
        decided_by: uuidToBin(c.accountId),
        updated_at: now,
      })
      .where('swap_id', '=', s.swap_id)
      .execute();

    if (nextState === 'approved') {
      const dateA = dateStr(s.date_a);
      const dateB = dateStr(s.date_b);
      await publishEvent(trx, 'workforce.swap.approved.v1', { swap_id: swapId, proposer_id: proposerId, peer_id: peerId, date_a: dateA, date_b: dateB }, c);
      const hours = await trx.selectFrom('workforce_branch_hours_view').select('timezone').where('branch_id', '=', s.branch_id).executeTakeFirst();
      const timezone = hours?.timezone ?? 'America/Sao_Paulo';
      // Os dois mudam nos dois dias; só quem cede o turno pode ter agendamento afetado.
      for (const [dateIso, giver, receiver] of [[dateA, proposerId, peerId], [dateB, peerId, proposerId]] as const) {
        for (const professionalId of [giver, receiver]) {
          await publishEvent(
            trx,
            'workforce.availability.changed.v1',
            {
              professional_id: professionalId,
              branch_id: branchId,
              from: localDateTimeToUtc(dateIso, '00:00', timezone).toISOString(),
              to: localDateTimeToUtc(addDaysIso(dateIso, 1), '00:00', timezone).toISOString(),
              cause: 'swap',
              ...(professionalId === receiver ? { affects_appointments: false } : {}),
            },
            c,
          );
        }
      }
    }
    await auditAction(trx, c, {
      action: 'workforce.swap.progress',
      target: { type: 'shift_swap', id: swapId },
      details: { step, state: nextState },
    });
  });

  return {
    swap_id: swapId,
    branch_id: branchId,
    proposer_id: proposerId,
    peer_id: peerId,
    date_a: dateStr(s.date_a),
    date_b: dateStr(s.date_b),
    state: nextState,
  };
}

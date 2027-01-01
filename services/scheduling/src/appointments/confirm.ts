import type { AppointmentState } from '@koovela/domain-appointment-state';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { publishAgendaEvent } from '../agenda/stream.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { NoteCrypto } from '../crypto.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { confirmOccupancy } from '../occupancy/hold.ts';
import { recordPolicyAcceptance } from '../policy/acceptance.ts';
import { getPolicyVersionById } from '../policy/versions.ts';
import { resolveConsumerAppointmentTenant, updateConsumerAppointmentState } from '../projections/consumer-index.ts';
import { incrementFutureCounter } from './counters.ts';
import { packageSessionOf, reservePackageSession } from './package-sessions.ts';
import { parseFrozen, transitionAppointment, type AppointmentRow } from './transition.ts';
import { buildAppointmentView, resolveDisplayMeta, type AppointmentView } from './view.ts';

export interface ConfirmAppointmentDeps {
  readonly tenantFor: (tenantId: string) => Kysely<SchedulingTenantDb>;
  readonly projections: Kysely<SchedulingProjectionsDb>;
  readonly ports: SchedulingPorts;
  readonly noteCrypto: NoteCrypto;
  readonly cache?: FreeTimeCache | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface ConfirmAppointmentInput {
  readonly appointmentId: string;
  readonly consumerId: string;
  readonly note?: string | null | undefined;
  readonly policyVersionAck?: string | null | undefined;
  readonly ip?: string | null | undefined;
  readonly device?: string | null | undefined;
  readonly paymentSatisfied?: boolean | undefined;
  readonly correlationId: string;
}

/**
 * Confirma o agendamento do consumidor (`RASCUNHO` ou `PENDENTE_PAGAMENTO` → `CONFIRMADO` / `PENDENTE_PAGAMENTO`)
 * (T011/T014; REQ-AGE-012/013/017/018):
 * resolve o tenant exclusivamente via índice global do consumidor, converte a reserva temporária em definitiva
 * na mesma transação e cifra a observação com envelope AES-GCM.
 */
export async function confirmMyAppointment(
  deps: ConfirmAppointmentDeps,
  input: ConfirmAppointmentInput,
): Promise<AppointmentView> {
  const resolved = await resolveConsumerAppointmentTenant(deps.projections, input.consumerId, input.appointmentId);
  if (!resolved) {
    throw new AppError('scheduling.appointment_not_found', 404);
  }
  const tenantId = resolved.tenant_id;

  const tenant = deps.tenantFor(tenantId);
  const now = deps.now?.() ?? new Date();
  const apptBin = uuidToBin(input.appointmentId);

  let holdExpiredToRaise = false;

  const result = await tenant.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', apptBin)
      .forUpdate()
      .executeTakeFirst();

    if (!row) {
      throw new AppError('scheduling.appointment_not_found', 404);
    }
    if (binToUuid(row.consumer_id) !== input.consumerId) {
      throw new AppError('authz.forbidden', 403);
    }

    if (row.state === 'EXPIRADO') {
      throw new AppError('scheduling.hold_expired', 410);
    }

    if (row.state === 'RASCUNHO' && row.occupancy_id) {
      const occ = await trx
        .selectFrom('scheduling_occupancy')
        .select(['kind', 'expires_at', 'released_at'])
        .where('occupancy_id', '=', row.occupancy_id)
        .forUpdate()
        .executeTakeFirst();

      const expired =
        !occ ||
        occ.released_at !== null ||
        (occ.kind === 'hold' && occ.expires_at !== null && new Date(occ.expires_at).getTime() <= now.getTime());

      if (expired) {
        await transitionAppointment(trx, {
          tenantId,
          row,
          toState: 'EXPIRADO',
          actorType: 'system',
          actorId: 'system:expire',
          origin: row.origin,
          reason: 'hold_expired',
          occurredAt: now,
          correlationId: input.correlationId,
        });
        holdExpiredToRaise = true;
        return null;
      }

      await confirmOccupancy(
        {
          tenant,
          trx,
          projections: deps.projections,
          ports: deps.ports,
          cache: deps.cache,
          now: deps.now,
        },
        {
          tenantId,
          occupancyId: binToUuid(row.occupancy_id),
          appointmentId: input.appointmentId,
          correlationId: input.correlationId,
        },
      );
    }

    const frozen = parseFrozen(row.frozen);
    const packageSession = packageSessionOf(frozen);
    if (
      input.policyVersionAck &&
      frozen.policy_version_id &&
      input.policyVersionAck !== frozen.policy_version_id
    ) {
      throw new AppError('scheduling.policy_disallowed', 409);
    }

    const policy =
      !input.paymentSatisfied && !packageSession && row.state === 'RASCUNHO' && deps.ports.policy?.getActivePolicyVersion
        ? await deps.ports.policy
            .getActivePolicyVersion({
              tenantId,
              businessId: binToUuid(row.business_id),
              branchId: binToUuid(row.branch_id),
              itemKind: row.item_kind,
              itemId: binToUuid(row.item_id),
              at: new Date(row.start_at),
              consumerId: input.consumerId,
              priceCents: BigInt(row.price_snapshot_cents),
            })
            .catch(() => null)
        : null;

    const toState: AppointmentState = policy?.requires_payment ? 'PENDENTE_PAGAMENTO' : 'CONFIRMADO';
    // Sinal exigido pela política, congelado no agendamento: é o valor que o checkout da 012 cobra (T028).
    const depositPatch =
      toState === 'PENDENTE_PAGAMENTO' && policy?.deposit_cents && policy.deposit_cents > 0n
        ? { frozen: JSON.stringify({ ...frozen, deposit_due_cents: policy.deposit_cents.toString() }) }
        : undefined;

    if (toState === 'CONFIRMADO') {
      await incrementFutureCounter(trx, {
        businessId: binToUuid(row.business_id),
        consumerId: input.consumerId,
        enforceLimit: true,
        now,
      });
    }

    if (packageSession && row.state === 'RASCUNHO') {
      // Sessão de pacote (T057): reserva na 012 antes de gravar a confirmação; recusa (sem saldo, vencido,
      // outra filial, conta de outro consumidor) desfaz a transação e devolve o erro da 012.
      await reservePackageSession(deps.ports, {
        tenantId,
        ref: packageSession,
        consumerId: input.consumerId,
        branchId: binToUuid(row.branch_id),
        itemKind: row.item_kind,
        itemId: binToUuid(row.item_id),
      });
    }

    const trimmedNote = input.note !== undefined ? (input.note?.trim() || null) : undefined;
    const sealedNote = trimmedNote !== undefined ? (trimmedNote ? deps.noteCrypto.seal(trimmedNote) : null) : undefined;

    const { updatedRow, eventType } = await transitionAppointment(trx, {
      tenantId,
      row,
      toState,
      actorType: 'consumer',
      actorId: input.consumerId,
      origin: row.origin,
      occurredAt: now,
      correlationId: input.correlationId,
      extraPatch:
        sealedNote !== undefined || depositPatch
          ? { ...(sealedNote !== undefined ? { note: sealedNote } : {}), ...(depositPatch ?? {}) }
          : undefined,
    });

    const policyVersionId =
      (typeof frozen.policy_version_id === 'string' ? frozen.policy_version_id : null) ??
      policy?.policy_version_id ??
      null;
    if (
      policyVersionId &&
      input.policyVersionAck &&
      input.policyVersionAck === policyVersionId
    ) {
      const pv = await getPolicyVersionById(trx, policyVersionId);
      if (pv) {
        await recordPolicyAcceptance(trx, {
          tenantId,
          appointmentId: input.appointmentId,
          policyVersionId: pv.policy_version_id,
          textSha256: pv.display_text_sha256,
          ip: input.ip ? input.ip.slice(0, 64) : null,
          device: input.device ? input.device.slice(0, 255) : null,
          channel: 'consumer',
          actorId: input.consumerId,
          correlationId: input.correlationId,
          now,
        });
      }
    }

    return { updatedRow, toState, eventType };
  });

  if (holdExpiredToRaise || !result) {
    await updateConsumerAppointmentState(deps.projections, {
      consumerId: input.consumerId,
      tenantId,
      appointmentId: input.appointmentId,
      state: 'EXPIRADO',
    });
    throw new AppError('scheduling.hold_expired', 410);
  }

  await updateConsumerAppointmentState(deps.projections, {
    consumerId: input.consumerId,
    tenantId,
    appointmentId: input.appointmentId,
    state: result.toState,
  });

  publishAgendaEvent({
    tenantId,
    branchId: binToUuid(result.updatedRow.branch_id),
    appointmentId: input.appointmentId,
    state: result.toState,
    eventType: result.eventType,
    occurredAt: now,
  });

  const meta = await resolveDisplayMeta(
    { ports: deps.ports, projections: deps.projections },
    { tenantId, row: result.updatedRow as AppointmentRow },
  );
  return buildAppointmentView(tenant, result.updatedRow as AppointmentRow, meta, now);
}

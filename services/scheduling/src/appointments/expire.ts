import { newId } from '@koovela/platform-outbox';
import { binToUuid } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { publishAgendaEvent } from '../agenda/stream.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { releaseOccupancy } from '../occupancy/release.ts';
import { getPolicyVersionById } from '../policy/versions.ts';
import { updateConsumerAppointmentState } from '../projections/consumer-index.ts';
import { parseFrozen, transitionAppointment, type AppointmentRow } from './transition.ts';

const DEFAULT_PAYMENT_PENDING_TIMEOUT_MS = 15 * 60_000;
const MIN_PAYMENT_PENDING_MINUTES = 5;
const MAX_PAYMENT_PENDING_MINUTES = 30;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Varredura de rascunhos (`RASCUNHO`) e pagamentos pendentes (`PENDENTE_PAGAMENTO`) vencidos (T011; REQ-AGE-011):
 * transiciona para `EXPIRADO`, libera ocupação temporária ainda aberta e atualiza a projeção global.
 * Usa o prazo congelado da política do agendamento (5–30 min, REQ-POL-004), com 15 min como fallback sem política.
 * O prazo da vez de série com sinal só corre depois da tentativa de cobrança (013, T043).
 */
export async function expireAppointmentDrafts(
  deps: {
    readonly tenant: Kysely<SchedulingTenantDb>;
    readonly projections?: Kysely<SchedulingProjectionsDb> | undefined;
    readonly cache?: FreeTimeCache | undefined;
    readonly now?: (() => Date) | undefined;
  },
  tenantId: string,
): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const minPaymentCutoff = new Date(now.getTime() - MIN_PAYMENT_PENDING_MINUTES * 60_000);

  const candidates = await deps.tenant
    .selectFrom('scheduling_appointment as a')
    .leftJoin('scheduling_occupancy as o', 'o.occupancy_id', 'a.occupancy_id')
    .leftJoin('scheduling_series_occurrence as so', 'so.appointment_id', 'a.appointment_id')
    .select(['a.appointment_id'])
    .where('a.state', 'in', ['RASCUNHO', 'PENDENTE_PAGAMENTO'])
    .where((eb) =>
      eb.or([
        eb('o.released_at', 'is not', null),
        eb.and([eb('o.kind', '=', 'hold'), eb('o.expires_at', '<=', now)]),
        eb.and([eb('a.state', '=', 'PENDENTE_PAGAMENTO'), eb('a.updated_at', '<=', minPaymentCutoff), eb.or([eb('so.deposit_charge', 'is', null), eb('so.deposit_charge', '<>', 'pending'), eb('a.start_at', '<=', now)])]),
      ]),
    )
    .limit(200)
    .execute();

  let count = 0;
  const correlationId = newId();

  for (const c of candidates) {
    const apptId = binToUuid(c.appointment_id);
    const transitioned = await deps.tenant.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('scheduling_appointment')
        .selectAll()
        .where('appointment_id', '=', c.appointment_id)
        .forUpdate()
        .executeTakeFirst();

      if (!row || (row.state !== 'RASCUNHO' && row.state !== 'PENDENTE_PAGAMENTO')) {
        return null;
      }

      const occ = row.occupancy_id
        ? await trx
            .selectFrom('scheduling_occupancy')
            .select(['kind', 'expires_at', 'released_at'])
            .where('occupancy_id', '=', row.occupancy_id)
            .executeTakeFirst()
        : undefined;

      const holdAlreadyGone = occ !== undefined && occ.released_at !== null;
      const holdExpired =
        occ !== undefined && occ.released_at === null && occ.kind === 'hold' && occ.expires_at !== null && new Date(occ.expires_at).getTime() <= now.getTime();

      if (!holdAlreadyGone && !holdExpired && row.state === 'PENDENTE_PAGAMENTO') {
        const frozen = parseFrozen(row.frozen);
        let timeoutMs = DEFAULT_PAYMENT_PENDING_TIMEOUT_MS;
        if (typeof frozen.policy_version_id === 'string' && UUID_RE.test(frozen.policy_version_id)) {
          const pv = await getPolicyVersionById(trx, frozen.policy_version_id);
          if (pv) {
            const clampedMin = Math.min(MAX_PAYMENT_PENDING_MINUTES, Math.max(MIN_PAYMENT_PENDING_MINUTES, pv.deposit_payment_minutes));
            timeoutMs = clampedMin * 60_000;
          }
        }
        if (new Date(row.updated_at).getTime() + timeoutMs > now.getTime()) {
          return null;
        }
      }

      if (row.occupancy_id && occ && occ.released_at === null) {
        await releaseOccupancy(
          {
            tenant: deps.tenant,
            trx,
            projections: deps.projections,
            cache: deps.cache,
            now: deps.now,
          },
          {
            tenantId,
            occupancyId: binToUuid(row.occupancy_id),
            reason: 'hold_abandoned',
            eventType: 'scheduling.hold.expired.v1',
            correlationId,
          },
        );
      }

      const reason = row.state === 'PENDENTE_PAGAMENTO' ? 'payment_timeout' : 'hold_expired';
      const { eventType, updatedRow } = await transitionAppointment(trx, {
        tenantId,
        row: row as AppointmentRow,
        toState: 'EXPIRADO',
        actorType: 'system',
        actorId: 'system:expire',
        origin: row.origin,
        reason,
        occurredAt: now,
        correlationId,
      });

      return { updatedRow, eventType };
    });

    if (transitioned) {
      count += 1;
      if (deps.projections) {
        await updateConsumerAppointmentState(deps.projections, {
          consumerId: binToUuid(transitioned.updatedRow.consumer_id),
          tenantId,
          appointmentId: apptId,
          state: 'EXPIRADO',
        });
      }
      publishAgendaEvent({
        tenantId,
        branchId: binToUuid(transitioned.updatedRow.branch_id),
        appointmentId: apptId,
        state: 'EXPIRADO',
        eventType: transitioned.eventType,
        occurredAt: now,
      });
    }
  }

  return count;
}

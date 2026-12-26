import { AppError } from '@koovela/platform-errors';
import type { DomainJob } from '@koovela/platform-runtime';
import { binToUuid } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { listAllTenantIdsFromSchemata, requestUuid } from '../events.ts';
import { seriesDepositChargesTotal } from '../metrics.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { publishOccurrenceEvent } from './events.ts';
import { awaitPayment } from './state.ts';

/**
 * Cobrança automática do sinal de cada vez da série (spec 013, T043; REQ-SER-003; research R6), pela rota da
 * 012, sempre depois da vez gravada:
 * - aprovada ou sem resposta do PSP: nada muda aqui, e `payments.payment.approved.v1` confirma o agendamento;
 * - recusada: a vez segue `PENDENTE_PAGAMENTO` até o prazo do pagamento, e o evento leva o aviso ao consumidor;
 * - consentimento revogado: além disso, a série passa a `awaiting_payment`;
 * - PSP fora do ar ou falha de rede: a cobrança continua `pending` e a próxima rodada repete a mesma chave.
 *
 * A 012 aceita uma tentativa por agendamento, então rodadas simultâneas não cobram duas vezes.
 */
export interface DepositChargeDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly ports: SchedulingPorts;
  readonly now?: (() => Date) | undefined;
}

type Outcome = { readonly charge: 'sent' } | { readonly charge: 'declined'; readonly reason: string } | null;

/** Nada a avisar: já foi pago ou cancelado, ou a 012 ainda espera a resposta do PSP. */
const SETTLED = new Set(['payments.appointment_not_payable', 'payments.unknown_state_pending']);
const REFUSED = new Set([
  'payments.card_consent_required',
  'payments.card_blocked',
  'payments.card_not_found',
  'payments.card_expired',
  'payments.online_not_allowed',
  'payments.disabled',
  'payments.idempotency_conflict',
]);
const CONSENT_REQUIRED = 'card_consent_required';

const BATCH = 50;

export async function chargeSeriesDeposits(deps: DepositChargeDeps, input: { readonly tenantId: string }): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const due = await deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .innerJoin('scheduling_series as s', 's.series_id', 'o.series_id')
    .innerJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.series_id', 'o.sequence', 'o.planned_start', 'a.appointment_id', 's.payment_mode', 's.card_authorization_ref'])
    .where('o.deposit_charge', '=', 'pending')
    .where('a.state', '=', 'PENDENTE_PAGAMENTO')
    .where('a.start_at', '>', now)
    .orderBy('o.planned_start')
    .limit(BATCH)
    .execute();

  let settled = 0;
  for (const o of due) {
    if (o.payment_mode !== 'deposit_per_occurrence') {
      // A pessoa trocou a forma de pagamento antes da cobrança: o cartão não é mais cobrado, e o prazo volta a
      // correr. `updated_at` fica como está para o materializador recriar a vez com a nova forma.
      await deps.tenant
        .updateTable('scheduling_series_occurrence')
        .set({ deposit_charge: null })
        .where('appointment_id', '=', o.appointment_id)
        .where('deposit_charge', '=', 'pending')
        .execute();
      continue;
    }
    const appointmentId = binToUuid(o.appointment_id);
    const seriesId = binToUuid(o.series_id);
    const outcome = await attempt(deps.ports, { tenantId: input.tenantId, appointmentId, seriesId, savedCardId: o.card_authorization_ref });
    seriesDepositChargesTotal.add(1, { outcome: outcome?.charge ?? 'retry' });
    if (!outcome) continue;

    const correlationId = requestUuid(`series-deposit:${appointmentId}`);
    const declined = await settle(deps.tenant, o, outcome, { ...input, seriesId, appointmentId, correlationId, now });
    settled += 1;
    if (declined && outcome.charge === 'declined' && outcome.reason === CONSENT_REQUIRED) {
      const series = await deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', o.series_id).executeTakeFirstOrThrow();
      if (series.card_authorization_ref === o.card_authorization_ref) await awaitPayment(deps.tenant, series, { tenantId: input.tenantId, correlationId, now });
    }
  }
  return settled;
}

async function attempt(
  ports: SchedulingPorts,
  input: { readonly tenantId: string; readonly appointmentId: string; readonly seriesId: string; readonly savedCardId: string | null },
): Promise<Outcome> {
  if (!input.savedCardId) return { charge: 'declined', reason: CONSENT_REQUIRED };
  if (!ports.payments?.createRecurringCharge) return null;
  try {
    const { state } = await ports.payments.createRecurringCharge({ ...input, savedCardId: input.savedCardId });
    return state === 'failed' ? { charge: 'declined', reason: 'card_declined' } : { charge: 'sent' };
  } catch (err) {
    const code = err instanceof AppError ? String(err.code) : '';
    if (SETTLED.has(code)) return { charge: 'sent' };
    if (REFUSED.has(code)) return { charge: 'declined', reason: code.slice('payments.'.length) };
    return null;
  }
}

/** Grava o resultado uma vez só; o prazo de pagamento da 009 conta daqui. Devolve se a vez ficou sem o sinal. */
async function settle(
  tenant: Kysely<SchedulingTenantDb>,
  o: { readonly appointment_id: Buffer; readonly sequence: number; readonly planned_start: Date },
  outcome: NonNullable<Outcome>,
  ctx: { readonly tenantId: string; readonly seriesId: string; readonly appointmentId: string; readonly correlationId: string; readonly now: Date },
): Promise<boolean> {
  return tenant.transaction().execute(async (trx) => {
    const unpaid = await trx
      .updateTable('scheduling_appointment')
      .set({ updated_at: ctx.now })
      .where('appointment_id', '=', o.appointment_id)
      .where('state', '=', 'PENDENTE_PAGAMENTO')
      .executeTakeFirst();
    const claimed = await trx
      .updateTable('scheduling_series_occurrence')
      .set({ deposit_charge: outcome.charge, updated_at: ctx.now })
      .where('appointment_id', '=', o.appointment_id)
      .where('deposit_charge', '=', 'pending')
      .executeTakeFirst();
    if (outcome.charge !== 'declined' || Number(claimed.numUpdatedRows) === 0 || Number(unpaid.numUpdatedRows) === 0) return false;
    await publishOccurrenceEvent(
      trx,
      'scheduling.series_occurrence.deposit_declined.v1',
      { seriesId: ctx.seriesId, sequence: o.sequence, appointmentId: ctx.appointmentId, plannedStart: new Date(o.planned_start), reason: outcome.reason },
      { tenantId: ctx.tenantId, correlationId: ctx.correlationId, actor: { kind: 'system' } },
    );
    return true;
  });
}

export function seriesDepositChargeJob(spaces: () => SchedulingSpaces, ports: () => SchedulingPorts): DomainJob {
  return {
    name: 'series-deposit-charge',
    everyMs: 60_000,
    run: async (db) => {
      const sp = spaces();
      let total = 0;
      for (const tenantId of await listAllTenantIdsFromSchemata(db)) {
        total += await chargeSeriesDeposits({ tenant: sp.tenant(tenantId), ports: ports() }, { tenantId }).catch((e: { code?: string }) => {
          if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return 0;
          throw e;
        });
      }
      return total;
    },
  };
}

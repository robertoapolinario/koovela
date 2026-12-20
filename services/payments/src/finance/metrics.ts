import { sql, type Kysely } from 'kysely';
import type { SchedulingPort } from '../clients/scheduling.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = Kysely<any>;

const RECEIVED_STATES = ['approved', 'partially_refunded', 'refunded', 'charged_back'];
const ONLINE_METHODS = ['pix', 'card', 'credit_card', 'debit_card'];
const KOOVELA_PARTIES = ['koovela', 'koovela_take', 'koovela_booking_fee', 'koovela_idle_fee'];

export interface MonthlyPaymentMetrics {
  readonly month: string;
  readonly gmv_cents: bigint;
  readonly online_gmv_cents: bigint;
  readonly koovela_fees_cents: bigint;
  /** Take rate efetivo em pontos-base: taxas da Koovela ÷ GMV online. */
  readonly effective_take_rate_bps: number;
  readonly psp_fees_cents: bigint;
  /** Agendamentos distintos com pagamento recebido no mês. */
  readonly paid_appointments: number;
  /**
   * Dos agendamentos pagos no mês, os que já estão concluídos na agenda (009). `null` quando a agenda não
   * está ligada a este serviço (testes e ambientes sem a 009).
   */
  readonly completed_paid_appointments: number | null;
}

export interface MonthlyMetricsOptions {
  readonly tenantId?: string;
  readonly scheduling?: Pick<SchedulingPort, 'getAppointmentStates'> | undefined;
}

const STATES_BATCH = 500;

/**
 * Métricas mensais de pagamentos do tenant para as specs 018, 019 e 023 (REQ-PAG-073): GMV (online e no
 * local), take rate efetivo, taxas do PSP e atendimentos pagos. O mês é o do recebimento, em UTC.
 */
export async function monthlyMetrics(
  db: Db,
  month: string,
  opts: MonthlyMetricsOptions = {},
): Promise<MonthlyPaymentMetrics> {
  const start = new Date(`${month}-01T00:00:00.000Z`);
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));

  const base = db
    .selectFrom('payments_payment')
    .where('state', 'in', RECEIVED_STATES)
    .where('voided_at', 'is', null)
    .where('created_at', '>=', start)
    .where('created_at', '<', end);

  const row = await base
    .select([
      sql<string>`COALESCE(SUM(amount_cents), 0)`.as('gmv'),
      sql<string>`COALESCE(SUM(CASE WHEN method IN (${sql.join(ONLINE_METHODS)}) THEN amount_cents ELSE 0 END), 0)`.as(
        'online',
      ),
      sql<string>`COALESCE(SUM(psp_fee_cents), 0)`.as('psp'),
      sql<string>`COUNT(DISTINCT COALESCE(appointment_ref, appointment_id))`.as('appointments'),
    ])
    .executeTakeFirstOrThrow();

  const fees = await db
    .selectFrom('payments_split as s')
    .innerJoin('payments_split_part as p', 'p.split_id', 's.id')
    .innerJoin('payments_payment as pay', 'pay.id', 's.payment_id')
    .select(sql<string>`COALESCE(SUM(p.amount_cents), 0)`.as('koovela'))
    .where('p.party', 'in', KOOVELA_PARTIES)
    .where('p.status', '!=', 'voided')
    .where('pay.state', 'in', RECEIVED_STATES)
    .where('pay.voided_at', 'is', null)
    .where('pay.created_at', '>=', start)
    .where('pay.created_at', '<', end)
    .executeTakeFirstOrThrow();

  const completed = await completedPaidAppointments(db, start, end, opts);
  const online = BigInt(row.online);
  const koovela = BigInt(fees.koovela);
  return {
    month,
    gmv_cents: BigInt(row.gmv),
    online_gmv_cents: online,
    koovela_fees_cents: koovela,
    effective_take_rate_bps: online > 0n ? Number((koovela * 10_000n) / online) : 0,
    psp_fees_cents: BigInt(row.psp),
    paid_appointments: Number(row.appointments),
    completed_paid_appointments: completed,
  };
}

/** Conta, entre os agendamentos pagos no período, os concluídos na agenda (consulta em lotes de 500). */
async function completedPaidAppointments(
  db: Db,
  start: Date,
  end: Date,
  opts: MonthlyMetricsOptions,
): Promise<number | null> {
  const getStates = opts.scheduling?.getAppointmentStates;
  if (!getStates || !opts.tenantId) return null;
  const rows = await db
    .selectFrom('payments_payment')
    .select(sql<string>`COALESCE(appointment_ref, appointment_id)`.as('appt_id'))
    .distinct()
    .where('state', 'in', RECEIVED_STATES)
    .where('voided_at', 'is', null)
    .where(sql<boolean>`COALESCE(appointment_ref, appointment_id) IS NOT NULL`)
    .where('created_at', '>=', start)
    .where('created_at', '<', end)
    .execute();
  const ids = rows.map((r) => String(r.appt_id));
  let completed = 0;
  for (let i = 0; i < ids.length; i += STATES_BATCH) {
    const states = await getStates.call(
      opts.scheduling,
      opts.tenantId,
      ids.slice(i, i + STATES_BATCH),
    );
    for (const state of states.values()) if (state === 'CONCLUIDO') completed += 1;
  }
  return completed;
}

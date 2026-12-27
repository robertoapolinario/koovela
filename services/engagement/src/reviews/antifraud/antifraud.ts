import { sql, type Selectable, type Transaction } from 'kysely';
import { metrics } from '@opentelemetry/api';
import type { EngagementTenantDb } from '../../db.ts';

type Trx = Transaction<EngagementTenantDb>;
type AppointmentRef = Selectable<EngagementTenantDb['engagement_appointment_ref']>;

const DAY_MS = 24 * 3_600_000;
/** Média diária dos últimos 90 dias e o fator fixo sobre ela (REQ-AVA-041; research R7). */
const AVERAGE_DAYS = 90;
const SPIKE_FACTOR = 3;

/** Dia no fuso da filial, `AAAA-MM-DD`. */
export const localDay = (at: Date, timezone: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

const daysBefore = (day: string, days: number): string => new Date(Date.parse(day) - days * DAY_MS).toISOString().slice(0, 10);

/** Pico: o mínimo do dia foi atingido e o volume passa de 3 vezes a média diária. Em inteiros, sem arredondar a média. */
export const isSpike = (today: number, previous90Days: number, minimum: number): boolean => today >= minimum && today * AVERAGE_DAYS > SPIKE_FACTOR * previous90Days;

/**
 * Conta a avaliação que está sendo enviada e diz se ela faz parte de um pico. A linha do dia fica travada até o fim da
 * transação: envios simultâneos são contados um a um, e nenhum passa sem ser visto. Avaliação removida depois continua
 * na conta, que é de envios.
 */
export async function countSubmission(trx: Trx, ref: AppointmentRef, now: Date, minimum: number): Promise<boolean> {
  const suspect = ref.origin === 'manual' && (await paidOnSite(trx, ref.appointment_id));
  const day = localDay(now, ref.timezone);
  const manual = suspect ? 1 : 0;
  await trx
    .insertInto('engagement_review_volume')
    .values({ business_id: ref.business_id, day, submitted: 1, manual_on_site: manual })
    .onDuplicateKeyUpdate({ submitted: sql`submitted + 1`, manual_on_site: sql`manual_on_site + ${manual}` })
    .execute();
  if (!suspect) return false;
  const today = await trx.selectFrom('engagement_review_volume').select('manual_on_site').where('business_id', '=', ref.business_id).where('day', '=', day).forUpdate().executeTakeFirstOrThrow();
  const previous = await trx
    .selectFrom('engagement_review_volume')
    .select((eb) => eb.fn.sum<string | null>('submitted').as('total'))
    .where('business_id', '=', ref.business_id)
    .where('day', '>=', daysBefore(day, AVERAGE_DAYS))
    .where('day', '<', day)
    .executeTakeFirstOrThrow();
  return isSpike(today.manual_on_site, Number(previous.total ?? 0), minimum);
}

async function paidOnSite(trx: Trx, appointmentId: Buffer): Promise<boolean> {
  const row = await trx.selectFrom('engagement_on_site_payment').select('payment_id').where('appointment_id', '=', appointmentId).where('voided', '=', false).limit(1).executeTakeFirst();
  return row !== undefined;
}

/** Alerta da Gestão até a 021 consumir o evento. Sem rótulo por negócio (CONST: sem dado de negócio em métrica). */
const heldBySpike = metrics.getMeter('koovela.engagement').createCounter('engagement_review_spike_held_total', { description: 'Avaliações retidas por pico de volume (REQ-AVA-041)' });
// Sem a série no zero, o primeiro pico depois de subir não apareceria no alerta.
heldBySpike.add(0);
export const recordSpike = (): void => heldBySpike.add(1);

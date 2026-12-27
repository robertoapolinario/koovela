import { binToUuid } from '@koovela/platform-tenancy';
import type { SchedulingPorts } from '../clients/index.ts';
import type { AppointmentOrigin } from '../db.ts';

/** Agendamentos por consulta à 012 (`getChargedIdleFee`). */
const PAGE = 500;

/**
 * O que a 012 precisa para cobrar a taxa de horário ocioso (T039 e T048; REQ-FIL-050/051): só a origem `idle_offer`
 * paga, e saúde nunca paga. O percentual fica com ela (G26, D61).
 */
export async function idleFeeContext(
  ports: Pick<SchedulingPorts, 'tenancy'>,
  tenantId: string,
  row: { readonly origin: AppointmentOrigin; readonly business_id: Buffer },
): Promise<{ readonly origin: AppointmentOrigin; readonly is_health_vertical: boolean | null }> {
  // Sem a 005 o resto do contexto continua valendo; o checkout confere a vertical por conta própria antes de cobrar.
  const businesses = await ports.tenancy.getBusinessesSummary({ tenantId }).catch(() => []);
  const business = businesses.find((b) => b.business_id === binToUuid(row.business_id));
  return { origin: row.origin, is_health_vertical: business?.health_restrictions ?? null };
}

/** Taxa retida nestes agendamentos; nula se a 012 não responder, para a tela não mostrar zero no lugar. */
export async function chargedIdleFee(ports: Pick<SchedulingPorts, 'payments'>, tenantId: string, appointmentIds: readonly string[]): Promise<bigint | null> {
  if (appointmentIds.length === 0) return 0n;
  if (!ports.payments?.getChargedIdleFee) return null;
  let total = 0n;
  try {
    for (let at = 0; at < appointmentIds.length; at += PAGE) total += await ports.payments.getChargedIdleFee({ tenantId, appointmentIds: appointmentIds.slice(at, at + PAGE) });
  } catch {
    return null;
  }
  return total;
}

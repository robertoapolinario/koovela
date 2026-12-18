import { AppError } from '@koovela/platform-errors';
import { TENANT_HEADER } from '@koovela/platform-tenancy';

/**
 * Contexto de pagamento do agendamento (009, `appointmentPaymentContext`), lido pelo checkout (T028):
 * dono, negócio, filial, estado, prazo da reserva e valor a cobrar.
 */
export interface AppointmentPaymentContext {
  readonly appointment_id: string;
  readonly business_id: string;
  readonly branch_id: string;
  readonly consumer_id: string;
  readonly state: string;
  readonly amount_cents: bigint;
  readonly amount_due_cents: bigint;
  readonly charge_kind: 'deposit' | 'full';
  readonly currency: string;
  readonly hold_expires_at: string | null;
}

export interface SchedulingPort {
  getPaymentContext(
    tenantId: string,
    appointmentId: string,
  ): Promise<AppointmentPaymentContext | null>;
}

export function httpSchedulingClient(opts: {
  readonly baseUrl: string;
  readonly token: () => string | undefined;
}): SchedulingPort {
  return {
    async getPaymentContext(tenantId, appointmentId) {
      const res = await fetch(
        `${opts.baseUrl}/v1/internal/scheduling/appointments/${encodeURIComponent(appointmentId)}/payment-context`,
        { headers: { authorization: `Bearer ${opts.token() ?? ''}`, [TENANT_HEADER]: tenantId } },
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new AppError('platform.dependency_unavailable', 503);
      const body = (await res.json()) as Record<string, unknown>;
      // Centavos chegam como inteiro no JSON e viram bigint aqui (constituição: dinheiro em centavos).
      return {
        ...(body as unknown as AppointmentPaymentContext),
        amount_cents: BigInt(String(body.amount_cents)),
        amount_due_cents: BigInt(String(body.amount_due_cents)),
      };
    },
  };
}

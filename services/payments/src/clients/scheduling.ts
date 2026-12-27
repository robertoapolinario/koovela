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
  readonly professional_id?: string | null | undefined;
  readonly service_id?: string | null | undefined;
  readonly state: string;
  readonly amount_cents: bigint;
  readonly amount_due_cents: bigint;
  readonly full_price_cents?: bigint | undefined;
  readonly loyalty_discount_cents?: bigint | undefined;
  readonly campaign_discount_cents?: bigint | undefined;
  /** De onde veio a reserva; `idle_offer` paga a taxa de horário ocioso (014, REQ-FIL-050). */
  readonly origin?: string | undefined;
  /** Nulo quando a 009 não conseguiu consultar a 005; o checkout confere a vertical por conta própria. */
  readonly is_health_vertical?: boolean | null | undefined;
  readonly charge_kind: 'deposit' | 'full';
  readonly currency: string;
  readonly hold_expires_at: string | null;
  readonly frozen?: {
    readonly commission_rule_version_id?: string | null | undefined;
    readonly commission_settings_version_id?: string | null | undefined;
    readonly [key: string]: unknown;
  } | undefined;
  /**
   * Serviço ou etapas do combo para o cálculo de comissão da 007. `null` quando a 009 não conseguiu montar as
   * etapas do combo; a cobrança então para, em vez de repassar comissão errada.
   */
  readonly commission?: AppointmentCommissionInput | null | undefined;
}

export interface AppointmentCommissionInput {
  readonly settings_version_id: string | null;
  readonly priced_at: string;
  readonly items: readonly {
    readonly position: number;
    readonly service_id: string;
    readonly full_price_cents: bigint;
    readonly discount_cents: bigint;
    readonly rule_version_id: string | null;
  }[];
}

export interface SchedulingPort {
  getPaymentContext(
    tenantId: string,
    appointmentId: string,
  ): Promise<AppointmentPaymentContext | null>;
  /** Estado atual de cada agendamento encontrado (métricas mensais, REQ-PAG-073). */
  getAppointmentStates?(
    tenantId: string,
    appointmentIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;
}

function parseCommission(raw: AppointmentCommissionInput): AppointmentCommissionInput {
  return {
    ...raw,
    items: raw.items.map((item) => ({
      ...item,
      full_price_cents: BigInt(String(item.full_price_cents)),
      discount_cents: BigInt(String(item.discount_cents)),
    })),
  };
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
        ...(body.full_price_cents !== undefined && body.full_price_cents !== null
          ? { full_price_cents: BigInt(String(body.full_price_cents)) }
          : {}),
        ...(body.loyalty_discount_cents !== undefined && body.loyalty_discount_cents !== null
          ? { loyalty_discount_cents: BigInt(String(body.loyalty_discount_cents)) }
          : {}),
        ...(body.campaign_discount_cents !== undefined && body.campaign_discount_cents !== null
          ? { campaign_discount_cents: BigInt(String(body.campaign_discount_cents)) }
          : {}),
        ...(body.commission ? { commission: parseCommission(body.commission as AppointmentCommissionInput) } : {}),
      };
    },
    async getAppointmentStates(tenantId, appointmentIds) {
      const res = await fetch(`${opts.baseUrl}/v1/internal/scheduling/appointments/states`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${opts.token() ?? ''}`,
          [TENANT_HEADER]: tenantId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ appointment_ids: appointmentIds }),
      });
      if (!res.ok) throw new AppError('platform.dependency_unavailable', 503);
      const body = (await res.json()) as { items: { appointment_id: string; state: string }[] };
      return new Map(body.items.map((i) => [i.appointment_id, i.state]));
    },
  };
}

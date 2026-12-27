import { AppError } from '@koovela/platform-errors';

export type BalanceOp = 'reserve' | 'consume' | 'release';

export interface PaymentsPort {
  /**
   * `balanceOperation` da 012 (T056/T057): reserva, consome ou devolve uma sessão de pacote para o agendamento.
   * Idempotente pelo livro (conta, tipo e agendamento); erros de regra (sem saldo, vencido, outra filial)
   * voltam como `AppError` com o código da 012.
   */
  balanceOperation(input: {
    readonly tenantId: string;
    readonly accountId: string;
    readonly op: BalanceOp;
    readonly appointmentId: string;
    readonly consumerId: string;
    readonly branchId?: string | undefined;
  }): Promise<{ readonly account_id: string; readonly available: number; readonly package_version_id?: string | undefined }>;
  /** Cartão com consentimento recorrente vigente do consumidor (012, `getRecurringConsent`); 404 → null. */
  getRecurringConsent?(input: { readonly tenantId: string; readonly consumerId: string }): Promise<{ readonly saved_card_id: string; readonly consent_recurring_at: string } | null>;
  /**
   * Cobra o sinal de uma vez da série no cartão com consentimento recorrente (012, `createRecurringCharge`).
   * Uma tentativa por agendamento, pela chave fixa. Recusa de regra volta como `AppError` com o código da 012;
   * PSP fora do ar ou falha de rede lança outro erro, e a mesma chamada pode ser repetida.
   */
  createRecurringCharge?(input: {
    readonly tenantId: string;
    readonly appointmentId: string;
    readonly savedCardId: string;
    readonly seriesId: string;
  }): Promise<{ readonly payment_id: string; readonly state: string }>;
  /** Taxa de horário ocioso vigente (012, G26), em pontos-base; nula sem configuração aprovada. */
  getIdleFeeBps?(): Promise<number | null>;
  /** Taxa de horário ocioso já retida nos pagamentos destes agendamentos (012); até 500 por chamada. */
  getChargedIdleFee?(input: { readonly tenantId: string; readonly appointmentIds: readonly string[] }): Promise<bigint>;
}

export function httpPaymentsClient(opts: { readonly baseUrl: string; readonly token: () => string | undefined }): PaymentsPort {
  const auth = (): string => {
    const tok = opts.token();
    if (!tok) throw new AppError('platform.dependency_unavailable', 503);
    return `Bearer ${tok}`;
  };
  return {
    async balanceOperation({ tenantId, accountId, op, appointmentId, consumerId, branchId }) {
      const res = await fetch(`${opts.baseUrl}/v1/internal/payments/balances/${encodeURIComponent(accountId)}/${op}`, {
        method: 'POST',
        headers: {
          authorization: auth(),
          'content-type': 'application/json',
          'x-tenant-id': tenantId,
          'idempotency-key': `${appointmentId}:${op}`,
        },
        body: JSON.stringify({ appointment_id: appointmentId, consumer_id: consumerId, ...(branchId ? { branch_id: branchId } : {}) }),
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) return (await res.json()) as { account_id: string; available: number; package_version_id?: string };
      const problem = (await res.json().catch(() => ({}))) as { code?: string };
      if (res.status === 404 || res.status === 409) {
        throw new AppError(problem.code ?? (res.status === 404 ? 'payments.balance_not_found' : 'payments.insufficient_balance'), res.status);
      }
      throw new Error(`payments balanceOperation falhou: ${res.status}`);
    },
    async getRecurringConsent({ consumerId }) {
      const res = await fetch(`${opts.baseUrl}/v1/internal/payments/consumers/${encodeURIComponent(consumerId)}/recurring-consent`, {
        headers: { authorization: auth() },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`payments getRecurringConsent falhou: ${res.status}`);
      return (await res.json()) as { saved_card_id: string; consent_recurring_at: string };
    },
    async getIdleFeeBps() {
      const res = await fetch(`${opts.baseUrl}/v1/internal/payments/idle-fee`, { headers: { authorization: auth() }, signal: AbortSignal.timeout(3000) });
      if (!res.ok) throw new Error(`payments getIdleFee falhou: ${res.status}`);
      // eslint-disable-next-line koovela/no-number-money -- pontos-base inteiros
      return ((await res.json()) as { idle_fee_bps: number | null }).idle_fee_bps;
    },
    async getChargedIdleFee({ tenantId, appointmentIds }) {
      const res = await fetch(`${opts.baseUrl}/v1/internal/payments/idle-fee/charged`, {
        method: 'POST',
        headers: { authorization: auth(), 'content-type': 'application/json', 'x-tenant-id': tenantId },
        body: JSON.stringify({ appointment_ids: appointmentIds }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`payments getChargedIdleFee falhou: ${res.status}`);
      // eslint-disable-next-line koovela/no-number-money -- JSON da 012; vira bigint aqui
      return BigInt(((await res.json()) as { charged_cents: number }).charged_cents);
    },
    async createRecurringCharge({ tenantId, appointmentId, savedCardId, seriesId }) {
      const res = await fetch(`${opts.baseUrl}/v1/internal/payments/appointments/${encodeURIComponent(appointmentId)}/recurring-charge`, {
        method: 'POST',
        headers: {
          authorization: auth(),
          'content-type': 'application/json',
          'x-tenant-id': tenantId,
          'idempotency-key': `${appointmentId}:recurring-charge`,
        },
        body: JSON.stringify({ saved_card_id: savedCardId, series_id: seriesId }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return (await res.json()) as { payment_id: string; state: string };
      const problem = (await res.json().catch(() => ({}))) as { code?: string };
      if (res.status < 500 && problem.code?.startsWith('payments.')) throw new AppError(problem.code, res.status);
      throw new Error(`payments createRecurringCharge falhou: ${res.status}`);
    },
  };
}

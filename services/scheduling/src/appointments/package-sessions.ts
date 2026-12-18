import type { Envelope, Topology } from '@koovela/platform-outbox';
import { AppError } from '@koovela/platform-errors';
import type { BalanceOp, SchedulingPorts } from '../clients/index.ts';
import { SCHEDULING_EXCHANGE } from '../domain.ts';

/**
 * Sessões de pacote no agendamento (T057; REQ-CAT-045/046, REQ-PAG-060 a 062; desenho aprovado em 2026-12-18):
 * - o rascunho guarda `balance_account_id` e `balance_reservation_id` (o próprio id do rascunho) em `frozen`;
 *   a remarcação copia `frozen`, então a reserva segue a cadeia sem nova operação no livro;
 * - confirmar reserva uma sessão (síncrono: sem sessão livre, vencido ou de outra filial, a confirmação falha);
 * - concluído e não comparecimento consomem a sessão (decisão A); cancelamento devolve a reserva, e a
 *   cobrança fora da política segue a 010 sem tocar no pacote.
 */
export interface PackageSessionRef {
  readonly accountId: string;
  readonly reservationId: string;
}

export function packageSessionOf(frozen: Record<string, unknown>): PackageSessionRef | null {
  const accountId = typeof frozen.balance_account_id === 'string' ? frozen.balance_account_id : null;
  const reservationId = typeof frozen.balance_reservation_id === 'string' ? frozen.balance_reservation_id : null;
  return accountId && reservationId ? { accountId, reservationId } : null;
}

export function packageSessionFrozen(balanceAccountId: string, appointmentId: string): Record<string, string> {
  return { balance_account_id: balanceAccountId, balance_reservation_id: appointmentId };
}

export function paymentSourceOf(frozen: Record<string, unknown>): { kind: 'balance'; account_id: string } | null {
  const ref = packageSessionOf(frozen);
  return ref ? { kind: 'balance', account_id: ref.accountId } : null;
}

export async function applyPackageSession(
  ports: SchedulingPorts,
  input: { readonly tenantId: string; readonly ref: PackageSessionRef; readonly op: BalanceOp; readonly consumerId: string; readonly branchId: string },
): Promise<{ readonly account_id: string; readonly available: number; readonly package_version_id?: string | undefined }> {
  const payments = ports.payments;
  if (!payments || !('balanceOperation' in payments)) throw new AppError('platform.dependency_unavailable', 503, { vars: { dependency: 'payments' } });
  return payments.balanceOperation({
    tenantId: input.tenantId,
    accountId: input.ref.accountId,
    op: input.op,
    appointmentId: input.ref.reservationId,
    consumerId: input.consumerId,
    branchId: input.branchId,
  });
}

/**
 * Reserva a sessão e confere se o pacote cobre o serviço ou combo do agendamento (REQ-CAT-045). Pacote de
 * outro serviço devolve a reserva e recusa com 422.
 */
export async function reservePackageSession(
  ports: SchedulingPorts,
  input: {
    readonly tenantId: string;
    readonly ref: PackageSessionRef;
    readonly consumerId: string;
    readonly branchId: string;
    readonly itemKind: 'service' | 'combo';
    readonly itemId: string;
  },
): Promise<void> {
  const state = await applyPackageSession(ports, { ...input, op: 'reserve' });
  if (!state.package_version_id) return;
  if (!ports.catalog.getPackageItem) throw new AppError('platform.dependency_unavailable', 503, { vars: { dependency: 'catalog' } });
  const item = await ports.catalog.getPackageItem({ tenantId: input.tenantId, packageVersionId: state.package_version_id });
  if (item && item.item_kind === input.itemKind && item.item_id === input.itemId) return;
  await applyPackageSession(ports, { ...input, op: 'release' });
  throw new AppError('scheduling.package_item_mismatch', 422);
}

const SETTLE: Record<string, BalanceOp> = {
  'scheduling.appointment.completed.v1': 'consume',
  'scheduling.appointment.no_show.v1': 'consume',
  'scheduling.appointment.cancelled_by_consumer.v1': 'release',
  'scheduling.appointment.cancelled_by_business.v1': 'release',
};

export const packageSessionsTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: 'scheduling.package_sessions',
  bindings: Object.keys(SETTLE),
  dlq: 'scheduling.package_sessions.dlq',
};

/**
 * Fecha a reserva da sessão quando o agendamento termina. O livro da 012 é idempotente por conta, tipo e
 * agendamento, então a reentrega não consome duas vezes; sem reserva (cancelamento de um rascunho, ou a reserva
 * já fechada pela outra operação) é ignorado. Falha de rede volta para a fila e vai à DLQ.
 */
export function packageSessionsConsumer(ports: () => SchedulingPorts) {
  return {
    topology: packageSessionsTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const op = SETTLE[env.event_type];
      const d = (env.data ?? {}) as Record<string, unknown>;
      const frozen = d.frozen && typeof d.frozen === 'object' ? (d.frozen as Record<string, unknown>) : {};
      const ref = packageSessionOf(frozen);
      if (!op || !ref || !env.tenant_id || typeof d.consumer_id !== 'string' || typeof d.branch_id !== 'string') return 'ignored';
      if (d.from_state === 'RASCUNHO' || d.from_state === 'PENDENTE_PAGAMENTO') return 'ignored';
      try {
        await applyPackageSession(ports(), { tenantId: env.tenant_id, ref, op, consumerId: d.consumer_id, branchId: d.branch_id });
      } catch (err) {
        if (err instanceof AppError && err.code === 'payments.balance_not_reserved') return 'not_reserved';
        throw err;
      }
      return op;
    },
  };
}

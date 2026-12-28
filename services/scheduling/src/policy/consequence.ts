import { evaluatePolicy, type PolicyEvaluation } from '@koovela/domain-policy';
import { AppError } from '@koovela/platform-errors';
import { binToUuid } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import { packageSessionOf } from '../appointments/package-sessions.ts';
import { parseFrozen, type AppointmentRow } from '../appointments/transition.ts';
import type { TenancyPort } from '../clients/tenancy.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { getNoShowCounter } from './counter.ts';
import { getActivePolicyVersionAt, getPolicyVersionById, type PolicyVersionRecord } from './versions.ts';

function parseCents(raw: unknown): bigint {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return 0n;
  return BigInt(raw);
}

/** Política do agendamento: a versão congelada na criação (REQ-POL-010) ou, sem ela, a vigente em `now`. */
export async function policyVersionOf(
  db: Kysely<SchedulingTenantDb> | Transaction<SchedulingTenantDb>,
  appt: Pick<AppointmentRow, 'frozen' | 'business_id'>,
  now: Date,
): Promise<PolicyVersionRecord | null> {
  const frozen = parseFrozen(appt.frozen);
  return typeof frozen.policy_version_id === 'string' ? getPolicyVersionById(db, frozen.policy_version_id) : getActivePolicyVersionAt(db, binToUuid(appt.business_id), now);
}

export interface HealthPolicyContext {
  readonly isHealth: boolean;
  readonly healthDepositCents: bigint | null;
}

/**
 * Lê da `005` (`tenancy`) se o negócio é de saúde e qual o sinal fixo efetivo configurado (D48; REQ-POL-003).
 */
export async function resolveBusinessHealth(
  tenancy: TenancyPort | undefined,
  tenantId: string,
  businessId: string,
): Promise<HealthPolicyContext> {
  if (!tenancy) {
    throw new AppError('platform.dependency_unavailable', 503, { vars: { dependency: 'tenancy' } });
  }
  let businesses;
  try {
    businesses = await tenancy.getBusinessesSummary({ tenantId });
  } catch (err) {
    throw new AppError('platform.dependency_unavailable', 503, { vars: { dependency: 'tenancy' }, cause: err });
  }
  const biz = businesses.find((b) => b.business_id === businessId);
  if (!biz) {
    throw new AppError('platform.dependency_unavailable', 503, { vars: { dependency: 'tenancy' } });
  }
  const isHealth = Boolean(biz.health_restrictions);
  const rawDeposit = biz.health_deposit_cents;
  const healthDepositCents = isHealth && rawDeposit && /^\d+$/.test(rawDeposit) ? BigInt(rawDeposit) : null;
  return { isHealth, healthDepositCents };
}

/**
 * Consequência da política congelada no agendamento (REQ-POL-022; sem versão congelada, a vigente agora). A
 * mesma conta mostra o total antes e aplica a multa depois. Com sessão de pacote (DF D58), a falta só consome
 * a sessão, e o cancelamento tardio devolve a sessão e mantém a multa em dinheiro.
 */
export async function policyConsequence(
  db: Kysely<SchedulingTenantDb> | Transaction<SchedulingTenantDb>,
  appt: AppointmentRow,
  now: Date,
  action: 'cancel' | 'no_show',
  health?: HealthPolicyContext,
): Promise<PolicyEvaluation | null> {
  const frozen = parseFrozen(appt.frozen);
  const businessId = binToUuid(appt.business_id);
  const consumerId = binToUuid(appt.consumer_id);
  const version = await policyVersionOf(db, appt, now);
  if (!version) return null;
  const counter = await getNoShowCounter(db, businessId, consumerId, now);
  return evaluatePolicy(
    version,
    {
      appointment_id: binToUuid(appt.appointment_id),
      service_id: binToUuid(appt.item_id),
      consumer_id: consumerId,
      start_at: new Date(appt.start_at),
      price_cents: BigInt(appt.price_snapshot_cents),
      deposit_paid_cents: parseCents(frozen.deposit_paid_cents),
      reschedule_count: 0,
      is_package: packageSessionOf(frozen) !== null,
      is_health: health?.isHealth ?? false,
      health_deposit_cents: health?.healthDepositCents ?? null,
    },
    now,
    { no_show_count_12m: counter.count_12m, has_recent_no_show_90d: counter.has_recent_90d, is_new_consumer: false },
    action,
  );
}

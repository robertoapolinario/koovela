import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import { getTenantView } from '../tenants.ts';
import type { TenantView, TransitionCommandInput } from '../views.ts';
import { recordAudit } from '../audit.ts';
import { transitionIn } from './state-machine.ts';
import { isSuspensionReason, reactivateIn, suspendIn, type SuspensionInput } from './suspension.ts';

/**
 * Transição explícita pedida pela API interna ou pelo CLI (spec 002, T061/T062; REQ-TEN-011/012).
 * Idempotente pelo estado: o tenant já no estado pedido volta como está, sem nova linha nem evento
 * (a mesma `Idempotency-Key` repetida cai aqui). As transições fora da tabela do data-model §3 são
 * recusadas pela máquina de estados (`tenancy.transition_not_allowed`).
 */
export async function transitionTenant(db: Kysely<TenancyDb>, cmd: TransitionCommandInput): Promise<TenantView> {
  const row = await db.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', uuidToBin(cmd.tenantId)).executeTakeFirst();
  if (!row) throw new AppError('tenancy.tenant_not_found', 404, { vars: { tenant_id: cmd.tenantId } });
  // Suspender e reativar passam pelo conjunto de motivos (T089): o motivo é o reason_code, a origem
  // é o serviço chamador (ou `tenancy`, para o SRE). Reativar fecha só o próprio motivo.
  const s: SuspensionInput = {
    tenantId: cmd.tenantId,
    reason: isSuspensionReason(cmd.reasonCode) ? cmd.reasonCode : 'manual',
    source: cmd.actor.type === 'service' ? cmd.actor.id : 'tenancy',
    actor: cmd.actor,
    note: cmd.reason,
    correlationId: cmd.correlationId,
  };
  // Spec 004 (T067): a transição pedida pela API interna entra na trilha na mesma transação.
  await db.transaction().execute(async (trx) => {
    if (cmd.to === 'suspended') await suspendIn(trx, s);
    else if (cmd.to === 'active' && row.state === 'suspended') await reactivateIn(trx, s);
    else if (row.state !== cmd.to) {
      await transitionIn(trx, {
        tenantId: cmd.tenantId,
        to: cmd.to,
        actor: cmd.actor,
        reason: cmd.reason,
        correlationId: cmd.correlationId,
        stateReason: cmd.to === 'active' ? null : (cmd.reasonCode ?? 'manual'),
      });
    }
    if (cmd.audit) {
      await recordAudit(trx, {
        action: 'internal.tenancy.transition',
        actor: cmd.actor,
        tenantId: cmd.tenantId,
        target: { type: 'tenant', id: cmd.tenantId },
        justification: cmd.reason,
        ip: cmd.audit.ip,
        requestId: cmd.audit.requestId,
        correlationId: cmd.correlationId,
        idempotencyKey: cmd.idempotencyKey,
        details: { to_state: cmd.to, ...(cmd.reasonCode ? { reason_code: cmd.reasonCode } : {}) },
      });
    }
  });
  return (await getTenantView(db, cmd.tenantId)) as TenantView;
}

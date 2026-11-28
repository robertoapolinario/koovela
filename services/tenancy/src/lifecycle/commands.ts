import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import { getTenantView } from '../tenants.ts';
import type { TenantView, TransitionCommandInput } from '../views.ts';
import { transition } from './state-machine.ts';

/**
 * Transição explícita pedida pela API interna ou pelo CLI (spec 002, T061/T062; REQ-TEN-011/012).
 * Idempotente pelo estado: o tenant já no estado pedido volta como está, sem nova linha nem evento
 * (a mesma `Idempotency-Key` repetida cai aqui). As transições fora da tabela do data-model §3 são
 * recusadas pela máquina de estados (`tenancy.transition_not_allowed`).
 */
export async function transitionTenant(db: Kysely<TenancyDb>, cmd: TransitionCommandInput): Promise<TenantView> {
  const row = await db.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', uuidToBin(cmd.tenantId)).executeTakeFirst();
  if (!row) throw new AppError('tenancy.tenant_not_found', 404, { vars: { tenant_id: cmd.tenantId } });
  if (row.state !== cmd.to) {
    await transition(db, {
      tenantId: cmd.tenantId,
      to: cmd.to,
      actor: cmd.actor,
      reason: cmd.reason,
      correlationId: cmd.correlationId,
      stateReason: cmd.to === 'active' ? null : (cmd.reasonCode ?? 'manual'),
    });
  }
  return (await getTenantView(db, cmd.tenantId)) as TenantView;
}

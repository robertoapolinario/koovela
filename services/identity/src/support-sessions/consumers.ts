import type { Kysely } from 'kysely';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { IdentityDb } from '../db.ts';
import { onTenantState } from './sessions.ts';

/**
 * Estado do tenant para a sessão de suporte (spec 003, T072; REQ-IDN-063): suspenso → as sessões
 * abertas viram só leitura; reativado → voltam ao normal. Fila própria sobre `tenancy.events`.
 */
export const tenantStateTopology: Topology = {
  exchange: 'tenancy.events',
  queue: 'identity.tenant-state',
  bindings: ['tenancy.tenant.suspended.v1', 'tenancy.tenant.reactivated.v1', 'tenancy.tenant.archived.v1'],
  dlq: 'identity.tenant-state.dlq',
};

export function tenantStateConsumer() {
  return {
    topology: tenantStateTopology,
    async handle(db: Kysely<IdentityDb>, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      await onTenantState(db, env.tenant_id, env.event_type === 'tenancy.tenant.reactivated.v1' ? 'active' : 'suspended', new Date(env.occurred_at));
      return 'applied';
    },
  };
}

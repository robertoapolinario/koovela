import type { Kysely } from 'kysely';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { BackofficeDb } from '../db.ts';

/** Projeção de tenants pelos eventos do `tenancy` (spec 004, T052; ver migração 0002). */
export const TENANT_PROJECTION_TOPOLOGY: Topology = { exchange: 'tenancy.events', queue: 'backoffice.tenancy.projection', bindings: ['tenancy.tenant.#'], dlq: 'backoffice.tenancy.projection.dlq' };

export async function projectTenant(db: Kysely<BackofficeDb>, env: Envelope): Promise<'applied' | 'ignored'> {
  const state = (env.data as { state?: unknown }).state;
  if (!env.tenant_id || typeof state !== 'string') return 'ignored';
  const at = new Date(env.occurred_at);
  const current = await db.selectFrom('backoffice_tenant_projection').select('updated_at').where('tenant_id', '=', uuidToBin(env.tenant_id)).executeTakeFirst();
  // Evento antigo fora de ordem não volta o estado.
  if (current && new Date(current.updated_at) > at) return 'ignored';
  await db.insertInto('backoffice_tenant_projection').values({ tenant_id: uuidToBin(env.tenant_id), state, vertical: null, updated_at: at }).onDuplicateKeyUpdate({ state, updated_at: at }).execute();
  return 'applied';
}

export const tenantProjectionConsumer = () => ({ topology: TENANT_PROJECTION_TOPOLOGY, handle: (db: Kysely<BackofficeDb>, env: Envelope) => projectTenant(db, env) });

/** Tenants ativos (com vertical, quando houver) para a prévia de afetados. */
export async function activeTenants(db: Kysely<BackofficeDb>): Promise<{ tenantId: string; vertical: string | null }[]> {
  return (await db.selectFrom('backoffice_tenant_projection').select(['tenant_id', 'vertical']).where('state', '=', 'active').execute()).map((r) => ({ tenantId: binToUuid(r.tenant_id), vertical: r.vertical }));
}

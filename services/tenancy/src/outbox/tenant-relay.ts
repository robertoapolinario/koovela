import type { Kysely } from 'kysely';
import { relayOnce, type Publisher } from '@koovela/platform-outbox';
import { binToUuid } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { sharedSpaces, type Spaces } from '../tenant-db.ts';
import { recordRelayed } from '../metrics.ts';

/**
 * Relay do outbox do `tenancy` em cada schema de tenant (spec 005, T074; research R14; CONST IX):
 * eventos e auditoria gravados na transação do estado, no próprio schema, e publicados aqui. A rodada
 * percorre os tenants que têm schema (`active`, `suspended`, `migration_pending`, `archived`), em
 * lotes, guardando um cursor: com N tenants, cada um é visitado a cada N/lote rodadas.
 */
export const RELAY_STATES = ['active', 'suspended', 'migration_pending', 'archived'] as const;

export function tenantOutboxRelay(opts: { readonly batchTenants?: number; readonly spaces?: () => Spaces; readonly onLag?: (tenantId: string, published: number) => void } = {}) {
  let cursor: Buffer | undefined;
  return async (db: Kysely<TenancyDb>, publisher: Publisher): Promise<number> => {
    let q = db.selectFrom('tenancy_tenant').select('tenant_id').where('state', 'in', [...RELAY_STATES]).orderBy('tenant_id').limit(opts.batchTenants ?? 50);
    if (cursor) q = q.where('tenant_id', '>', cursor);
    const tenants = await q.execute();
    cursor = tenants.length < (opts.batchTenants ?? 50) ? undefined : tenants.at(-1)?.tenant_id;
    let total = 0;
    for (const t of tenants) {
      const id = binToUuid(t.tenant_id);
      const n = await relayOnce((opts.spaces ?? sharedSpaces)().tenant(id), DOMAIN, publisher).catch((e: { code?: string }) => {
        // Tenant ainda sem a migração da 005 (tabela inexistente): nada a publicar.
        if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return 0;
        throw e;
      });
      if (n) opts.onLag?.(id, n);
      total += n;
    }
    if (total) recordRelayed(total);
    return total;
  };
}

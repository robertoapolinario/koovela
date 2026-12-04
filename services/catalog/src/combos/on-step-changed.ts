import type { Envelope, Topology } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { CATALOG_EXCHANGE } from '../domain.ts';
import { deactivateDependentCombosAndPackages } from '../services/services.ts';
import { sharedSpaces, type CatalogSpaces } from '../tenant-db.ts';

export const stepChangedTopology: Topology = {
  exchange: CATALOG_EXCHANGE,
  queue: 'catalog.step-changed',
  bindings: ['catalog.service.deactivated.v1', 'catalog.combo.deactivated.v1'],
  dlq: 'catalog.step-changed.dlq',
};

/**
 * Consumidor assíncrono idempotente (T035/T040): garante que desativação de serviço/combo recebida
 * pelo barramento também desative combos e pacotes dependentes fora da requisição original.
 */
export function stepChangedConsumer(spaces: () => CatalogSpaces = sharedSpaces) {
  return {
    topology: stepChangedTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      const d = env.data as { item_kind?: string; item_id?: string; business_id?: string };
      if (!d.item_id || !d.business_id) return 'ignored';
      const tenant = spaces().tenant(env.tenant_id);
      return tenant.transaction().execute(async (trx) => {
        const dup = await trx
          .insertInto('catalog_inbox')
          .ignore()
          .values({ consumer: stepChangedTopology.queue, event_id: uuidToBin(env.event_id) })
          .executeTakeFirst();
        if (Number(dup.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';

        const now = new Date();
        const caller = {
          accountId: env.actor.id,
          tenantId: env.tenant_id!,
          roles: ['system'],
          branchScope: null,
          ip: '0.0.0.0',
          requestId: env.event_id,
          correlationId: env.correlation_id,
        };
        if (env.event_type === 'catalog.service.deactivated.v1') {
          await deactivateDependentCombosAndPackages(trx, d.item_id!, d.business_id!, caller, now);
          return 'cascaded_service';
        }
        if (env.event_type === 'catalog.combo.deactivated.v1') {
          await trx
            .updateTable('catalog_package')
            .set({ state: 'inactive', updated_at: now })
            .where('item_kind', '=', 'combo')
            .where('item_id', '=', uuidToBin(d.item_id!))
            .where('state', '=', 'active')
            .execute();
          return 'cascaded_combo';
        }
        return 'ignored';
      });
    },
  };
}

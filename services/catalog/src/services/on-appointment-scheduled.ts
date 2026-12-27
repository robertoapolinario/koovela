import type { Envelope, Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { sharedSpaces, type CatalogSpaces } from '../tenant-db.ts';
import { markServiceUsed } from './services.ts';

export const appointmentServiceUsedTopology: Topology = {
  exchange: 'scheduling.events',
  queue: 'catalog.appointment-service-used',
  bindings: ['scheduling.appointment.drafted.v1', 'scheduling.appointment.confirmed.v1'],
  dlq: 'catalog.appointment-service-used.dlq',
};

/**
 * Marca serviços como `used = true` quando aparecem em um agendamento (`009`),
 * impedindo exclusão definitiva de serviço já agendado (spec 006).
 * Idempotente por `catalog_inbox`.
 */
export function appointmentServiceUsedConsumer(spaces: () => CatalogSpaces = sharedSpaces) {
  return {
    topology: appointmentServiceUsedTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      const d = (env.data ?? {}) as { item_kind?: string; item_id?: string };
      if (!d.item_id) return 'ignored';

      const tenant = spaces().tenant(env.tenant_id);
      return tenant.transaction().execute(async (trx) => {
        const dup = await trx
          .insertInto('catalog_inbox')
          .ignore()
          .values({ consumer: appointmentServiceUsedTopology.queue, event_id: env.event_id })
          .executeTakeFirst();
        if (Number(dup.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';

        if (d.item_kind === 'combo') {
          const steps = await trx
            .selectFrom('catalog_combo_step as s')
            .innerJoin('catalog_combo_version as v', 'v.combo_version_id', 's.combo_version_id')
            .select('s.service_id')
            .distinct()
            .where('v.combo_id', '=', uuidToBin(d.item_id!))
            .execute();
          for (const step of steps) {
            await markServiceUsed(trx, binToUuid(step.service_id));
          }
          return 'marked_combo';
        }

        if (d.item_kind === 'service') {
          await markServiceUsed(trx, d.item_id!);
          return 'marked_service';
        }

        return 'ignored';
      });
    },
  };
}

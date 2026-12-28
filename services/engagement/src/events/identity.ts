import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { DomainModule } from '@koovela/platform-runtime';
import { createLogger } from '@koovela/platform-logger';
import { uuidToBin } from '@koovela/platform-tenancy';
import { z } from 'zod';
import { isMissingSchema } from '../reviews/events.ts';
import { ANONYMOUS_AUTHOR } from '../reviews/rules.ts';
import { listTenantIds, type EngagementSpaces } from '../tenant-db.ts';
import { applyOnce } from './once.ts';

const log = createLogger({ service: 'engagement', level: 'info' });
const CONSUMER = 'engagement.consumer_deactivated';

export const identityTopology: Topology = {
  exchange: 'identity.events',
  queue: CONSUMER,
  bindings: ['identity.consumer.deactivated.v1'],
  dlq: `${CONSUMER}.dlq`,
};

const deactivatedData = z.object({
  consumer_id: z.uuid(),
  erasure_request_id: z.uuid().optional(),
});

/**
 * Anonimiza o nome do autor das avaliações para `"cliente Koovela"` quando a conta do consumidor
 * é excluída/desativada (spec 016, T040 parcial, LGPD), mantendo nota e texto, e apaga a cópia do nome na ficha (020).
 * Idempotente via `engagement_inbox` em cada tenant.
 */
export async function applyConsumerDeactivated(spaces: EngagementSpaces, env: Envelope): Promise<number> {
  const { consumer_id } = deactivatedData.parse(env.data);
  const consumerBin = uuidToBin(consumer_id);
  const tenants = await listTenantIds(spaces.global);
  let applied = 0;

  for (const tenantId of tenants) {
    try {
      const didApply = await applyOnce(
        spaces,
        { tenantId, consumer: CONSUMER, eventId: env.event_id },
        async (trx) => {
          await trx
            .updateTable('engagement_review')
            .set({ author_display: ANONYMOUS_AUTHOR, show_first_name: false })
            .where('consumer_id', '=', consumerBin)
            .execute();
          await trx.deleteFrom('engagement_records_contact').where('consumer_id', '=', consumerBin).execute();
        },
      );
      if (didApply) applied += 1;
    } catch (err) {
      if (!isMissingSchema(err)) {
        log.warn({ err, tenant_id: tenantId }, 'falha ao anonimizar autor de avaliações no tenant');
        throw err;
      }
    }
  }
  return applied;
}

type Consumer = NonNullable<DomainModule['consumers']>[number];

export const identityConsumer = (spaces: () => EngagementSpaces): Consumer => ({
  topology: identityTopology,
  handle: (_db, env) => applyConsumerDeactivated(spaces(), env),
});

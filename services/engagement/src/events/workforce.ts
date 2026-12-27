import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { DomainModule } from '@koovela/platform-runtime';
import { uuidToBin } from '@koovela/platform-tenancy';
import { z } from 'zod';
import type { EngagementSpaces } from '../tenant-db.ts';
import { applyOnce } from './once.ts';

const CONSUMER = 'engagement.former_professionals';
const topology: Topology = { exchange: 'workforce.events', queue: CONSUMER, bindings: ['workforce.engagement.ended.v1'], dlq: `${CONSUMER}.dlq` };

const endedData = z.object({ professional_id: z.uuid() });

/** Quem saiu do negócio perde a nota pública; as avaliações continuam na média do estabelecimento. */
export async function applyEngagementEnded(spaces: EngagementSpaces, env: Envelope): Promise<boolean> {
  if (!env.tenant_id) return false;
  const { professional_id } = endedData.parse(env.data);
  return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, async (trx) => {
    await trx.insertInto('engagement_former_professional').ignore().values({ professional_id: uuidToBin(professional_id), ended_at: new Date(env.occurred_at) }).execute();
  });
}

type Consumer = NonNullable<DomainModule['consumers']>[number];

export const workforceConsumer = (spaces: () => EngagementSpaces): Consumer => ({
  topology,
  handle: (_db, env) => applyEngagementEnded(spaces(), env),
});

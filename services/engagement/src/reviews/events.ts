import type { Kysely, Transaction } from 'kysely';
import { createLogger } from '@koovela/platform-logger';
import { createEnvelope, enqueue, newId, relayOnce, type Publisher } from '@koovela/platform-outbox';
import { currentContext } from '@koovela/platform-tenant-context';
import type { EngagementTenantDb } from '../db.ts';
import { DOMAIN, ENGAGEMENT_EXCHANGE } from '../domain.ts';
import { listTenantIds, sharedSpaces, type EngagementSpaces } from '../tenant-db.ts';

const log = createLogger({ service: 'engagement', level: 'info' });

type Trx = Transaction<EngagementTenantDb>;

/** O que os outros domínios recebem de uma avaliação: nunca o comentário nem quem a escreveu (T004; CONST IV). */
export interface ReviewEventData {
  readonly review_id: string;
  readonly appointment_id: string;
  readonly business_id: string;
  readonly branch_id: string;
  readonly professional_id: string | null;
  readonly rating: number;
  readonly visibility: 'public' | 'private';
}

export type ReviewChange = 'submitted' | 'edited' | 'removed';

/** O ator é o serviço, e não o consumidor: o id do autor identificaria quem avaliou. */
const ACTOR = { type: 'system', id: 'svc-engagement' } as const;

async function publish(trx: Trx, tenantId: string, eventType: string, data: Record<string, unknown>): Promise<void> {
  const env = createEnvelope({ event_type: eventType, tenant_id: tenantId, actor: ACTOR, correlation_id: currentContext()?.correlation_id ?? newId(), data });
  await enqueue(trx, DOMAIN, ENGAGEMENT_EXCHANGE, env);
}

export async function enqueueReviewChange(trx: Trx, tenantId: string, change: ReviewChange, d: ReviewEventData): Promise<void> {
  // Campos escolhidos um a um: nada que o chamador tenha a mais vai para o evento.
  await publish(trx, tenantId, `engagement.review.${change}.v1`, {
    review_id: d.review_id,
    appointment_id: d.appointment_id,
    business_id: d.business_id,
    branch_id: d.branch_id,
    professional_id: d.professional_id,
    rating: d.rating,
    visibility: d.visibility,
    low_rating: d.rating <= 2,
  });
}

/** Hora de pedir (ou lembrar) a avaliação; quem avisa o consumidor é a 011. */
export async function enqueueReviewRequest(trx: Trx, tenantId: string, d: { readonly appointmentId: string; readonly consumerId: string; readonly reminder: boolean }): Promise<void> {
  await publish(trx, tenantId, 'engagement.review_request.due.v1', { appointment_id: d.appointmentId, consumer_id: d.consumerId, reminder: d.reminder });
}

/** Publica o outbox de cada schema de tenant; o do banco padrão não existe neste domínio. */
export function tenantOutboxRelay(spaces: () => EngagementSpaces = sharedSpaces) {
  return async (db: Kysely<unknown>, publisher: Publisher): Promise<number> => {
    let total = 0;
    for (const tenantId of await listTenantIds(db)) {
      try {
        total += await relayOnce(spaces().tenant(tenantId), DOMAIN, publisher);
      } catch (err) {
        // Tenant ainda sem a migração do domínio fica para a próxima; o erro de um não para os outros.
        if (!isMissingSchema(err)) log.warn({ err, tenant_id: tenantId }, 'publicação dos eventos falhou no tenant');
      }
    }
    return total;
  };
}

export const isMissingSchema = (err: unknown): boolean => ['ER_NO_SUCH_TABLE', 'ER_BAD_DB_ERROR'].includes((err as { code?: string }).code ?? '');

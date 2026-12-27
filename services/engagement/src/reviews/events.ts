import type { Kysely, Selectable, Transaction } from 'kysely';
import { createLogger } from '@koovela/platform-logger';
import { createEnvelope, enqueue, newId, relayOnce, type Publisher } from '@koovela/platform-outbox';
import { binToUuid } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import type { EngagementTenantDb, HoldReason, ModerationDecision, ReportReason } from '../db.ts';
import { DOMAIN, ENGAGEMENT_EXCHANGE } from '../domain.ts';
import { recordReviewEvent } from '../metrics.ts';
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
  readonly hold_reason?: HoldReason | null | undefined;
}

export type ReviewChange = 'submitted' | 'held' | 'published' | 'edited' | 'removed';

/** O ator é o serviço, e não o consumidor: o id do autor identificaria quem avaliou. */
const ACTOR = { type: 'system', id: 'svc-engagement' } as const;

async function publish(trx: Trx, tenantId: string, eventType: string, data: Record<string, unknown>): Promise<void> {
  const env = createEnvelope({ event_type: eventType, tenant_id: tenantId, actor: ACTOR, correlation_id: currentContext()?.correlation_id ?? newId(), data });
  await enqueue(trx, DOMAIN, ENGAGEMENT_EXCHANGE, env);
  recordReviewEvent(eventType, data.hold_reason);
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
    ...(change === 'held' ? { hold_reason: d.hold_reason } : {}),
  });
}

/** O evento a partir da linha da avaliação. */
export async function announceReview(trx: Trx, tenantId: string, r: Selectable<EngagementTenantDb['engagement_review']>, change: ReviewChange): Promise<void> {
  await enqueueReviewChange(trx, tenantId, change, {
    review_id: binToUuid(r.review_id),
    appointment_id: binToUuid(r.appointment_id),
    business_id: binToUuid(r.business_id),
    branch_id: binToUuid(r.branch_id),
    professional_id: r.professional_id ? binToUuid(r.professional_id) : null,
    rating: r.rating,
    // Só a avaliação de saúde nasce sem data de publicação.
    visibility: r.publish_at ? 'public' : 'private',
    hold_reason: r.hold_reason,
  });
}

/** Hora de pedir (ou lembrar) a avaliação; quem avisa o consumidor é a 011. */
export async function enqueueReviewRequest(trx: Trx, tenantId: string, d: { readonly appointmentId: string; readonly consumerId: string; readonly reminder: boolean }): Promise<void> {
  await publish(trx, tenantId, 'engagement.review_request.due.v1', { appointment_id: d.appointmentId, consumer_id: d.consumerId, reminder: d.reminder });
}

/** Primeira resposta do estabelecimento: a 011 avisa o consumidor. O texto e quem respondeu não vão no evento. */
export async function enqueueReplyPosted(trx: Trx, tenantId: string, d: { readonly reviewId: string; readonly appointmentId: string; readonly consumerId: string }): Promise<void> {
  await publish(trx, tenantId, 'engagement.review_reply.posted.v1', { review_id: d.reviewId, appointment_id: d.appointmentId, consumer_id: d.consumerId });
}

/** Denúncia aberta: só o motivo da lista; o que o estabelecimento escreveu fica no domínio. */
export async function enqueueReportOpened(trx: Trx, tenantId: string, d: { readonly reportId: string; readonly reviewId: string; readonly reason: ReportReason; readonly dueAt: Date }): Promise<void> {
  await publish(trx, tenantId, 'engagement.review_report.opened.v1', { report_id: d.reportId, review_id: d.reviewId, reason: d.reason, due_at: d.dueAt.toISOString() });
}

interface DecisionEvent {
  readonly reviewId: string;
  /** Nulo quando a avaliação foi retida pela triagem, sem denúncia. */
  readonly reportId: string | null;
  readonly appointmentId: string;
  readonly branchId: string;
  readonly decision: ModerationDecision;
  /** Escrito por quem modera, para os dois lados; já conferido, sem dado pessoal. */
  readonly reason: string;
}

/** Decisão da moderação: a 011 avisa o consumidor e o estabelecimento (REQ-AVA-033). */
export async function enqueueDecision(trx: Trx, tenantId: string, d: DecisionEvent): Promise<void> {
  await publish(trx, tenantId, 'engagement.review_report.decided.v1', {
    review_id: d.reviewId,
    report_id: d.reportId,
    appointment_id: d.appointmentId,
    branch_id: d.branchId,
    decision: d.decision,
    reason: d.reason,
  });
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

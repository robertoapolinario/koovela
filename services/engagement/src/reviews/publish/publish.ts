import type { DomainJob } from '@koovela/platform-runtime';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { announceReview } from '../events.ts';
import { applyRating, rebuildRatings } from '../projections/ratings.ts';
import { perTenantJob } from '../tenant-job.ts';

const BATCH = 100;

/** Publica um lote de avaliações vencidas do tenant, com ou sem resposta (REQ-AVA-010). Cada uma sai uma vez só. */
export async function publishDue(spaces: EngagementSpaces, tenantId: string, now: Date): Promise<number> {
  return spaces.tenant(tenantId).transaction().execute(async (trx) => {
    const due = await trx
      .selectFrom('engagement_review')
      .selectAll()
      .where('state', '=', 'scheduled')
      .where('publish_at', '<=', now)
      .orderBy('publish_at')
      .limit(BATCH)
      .forUpdate()
      .skipLocked()
      .execute();
    if (due.length === 0) return 0;
    // Primeiro as avaliações, depois as notas: a mesma ordem de travas da edição, da remoção e da reconstrução.
    await trx.updateTable('engagement_review').set({ state: 'published' }).where('review_id', 'in', due.map((r) => r.review_id)).execute();
    for (const r of due) {
      await applyRating(trx, r, { sum: r.rating, count: 1 }, now);
      await announceReview(trx, tenantId, r, 'published');
    }
    return due.length;
  });
}

interface JobDeps {
  readonly spaces: () => EngagementSpaces;
  readonly now?: (() => Date) | undefined;
}

/** Publicação das avaliações que completaram 48 h, a cada minuto. */
export const publishReviewsJob = (deps: JobDeps): DomainJob =>
  perTenantJob('review-publish', 60_000, async (tenantId) => {
    let total = 0;
    for (;;) {
      const published = await publishDue(deps.spaces(), tenantId, deps.now?.() ?? new Date());
      total += published;
      if (published < BATCH) return total;
    }
  });

/** Reconstrução diária das notas: a janela de 12 meses anda mesmo sem avaliação nova. */
export const rebuildRatingsJob = (deps: JobDeps): DomainJob =>
  perTenantJob('review-ratings-rebuild', 24 * 3_600_000, (tenantId) => rebuildRatings(deps.spaces().tenant(tenantId), deps.now?.() ?? new Date()));

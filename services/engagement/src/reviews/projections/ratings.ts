import { sql, type Kysely, type Transaction } from 'kysely';
import type { EngagementTenantDb, RatingScope } from '../../db.ts';
import { averageX10, twelveMonthsBefore } from '../rules.ts';

type Trx = Transaction<EngagementTenantDb>;

export interface RatingSummary {
  /** Uma casa decimal; nula com menos de 5 avaliações (REQ-AVA-013). */
  readonly average: number | null;
  readonly count_12m: number;
}

export function toSummary(sum: number, count: number): RatingSummary {
  const x10 = averageX10(sum, count);
  return { average: x10 === null ? null : x10 / 10, count_12m: count };
}

export interface RatedReview {
  readonly business_id: Buffer;
  readonly branch_id: Buffer;
  readonly professional_id: Buffer | null;
  readonly publish_at: Date | null;
}

/** Soma ou tira uma avaliação das notas do negócio, da filial e do profissional, na transação que a mudou. */
export async function applyRating(trx: Trx, r: RatedReview, delta: { readonly sum: number; readonly count: number }, now: Date): Promise<void> {
  // Fora dos 12 meses ela já não conta.
  if (!r.publish_at || r.publish_at <= twelveMonthsBefore(now)) return;
  const scopes: [RatingScope, Buffer | null][] = [['business', r.business_id], ['branch', r.branch_id], ['professional', r.professional_id]];
  for (const [scope, id] of scopes) {
    if (!id) continue;
    await trx
      .insertInto('engagement_rating_projection')
      .values({ scope, scope_id: id, business_id: r.business_id, sum_12m: Math.max(delta.sum, 0), count_12m: Math.max(delta.count, 0), updated_at: now })
      .onDuplicateKeyUpdate({ sum_12m: sql`GREATEST(sum_12m + ${delta.sum}, 0)`, count_12m: sql`GREATEST(count_12m + ${delta.count}, 0)`, updated_at: now })
      .execute();
  }
}

/**
 * Refaz as notas do tenant a partir das avaliações: tira as que passaram de 12 meses e corrige qualquer desvio.
 * Trava as avaliações antes das notas, na mesma ordem de quem publica, edita ou remove.
 */
export async function rebuildRatings(tenant: Kysely<EngagementTenantDb>, now: Date): Promise<number> {
  return tenant.transaction().execute(async (trx) => {
    const since = twelveMonthsBefore(now);
    const rows: { scope: RatingScope; scope_id: Buffer; business_id: Buffer; sum_12m: number; count_12m: number }[] = [];
    for (const scope of ['business', 'branch', 'professional'] as const) {
      const column = `${scope}_id` as const;
      const found = await trx
        .selectFrom('engagement_review')
        .select((eb) => [column, eb.fn.min('business_id').as('owner_id'), eb.fn.sum<string>('rating').as('sum'), eb.fn.countAll<string>().as('count')])
        .where('state', '=', 'published')
        .where('publish_at', '>', since)
        .where(column, 'is not', null)
        .groupBy(column)
        .forShare()
        .execute();
      for (const f of found) rows.push({ scope, scope_id: f[column] as Buffer, business_id: f.owner_id as Buffer, sum_12m: Number(f.sum), count_12m: Number(f.count) });
    }
    await trx.deleteFrom('engagement_rating_projection').execute();
    if (rows.length > 0) await trx.insertInto('engagement_rating_projection').values(rows.map((r) => ({ ...r, updated_at: now }))).execute();
    return rows.length;
  });
}

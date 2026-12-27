import type { DomainJob } from '@koovela/platform-runtime';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { StorefrontPort } from '../../clients/ports.ts';
import type { RatingScope } from '../../db.ts';
import type { Enabled } from '../../release-flag.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { perTenantJob } from '../tenant-job.ts';
import { averageX10 } from '../rules.ts';
import type { RatingSummary } from './ratings.ts';

export interface SummaryDeps {
  readonly spaces: () => EngagementSpaces;
  readonly storefront: () => StorefrontPort;
  readonly enabled: () => Promise<Enabled>;
  readonly now?: (() => Date) | undefined;
}

const keyOf = (r: { readonly scope: string; readonly scope_id: Buffer }) => `${r.scope}:${binToUuid(r.scope_id)}`;

/**
 * Deixa a tabela global da vitrine igual às notas do tenant, só com o que o público pode ver agora. Negócio suspenso,
 * despublicado, de saúde ou com a exibição desligada sai na rodada seguinte. Devolve quantas linhas mudaram.
 */
export async function syncRatingSummary(deps: SummaryDeps, tenantId: string): Promise<number> {
  const spaces = deps.spaces();
  const now = deps.now?.() ?? new Date();
  const tenant = spaces.tenant(tenantId);
  const wanted = new Map<string, { scope: RatingScope; scope_id: Buffer; average_x10: number | null; count_12m: number }>();
  const ratings = (await deps.enabled())(tenantId)
    ? await tenant
        .selectFrom('engagement_rating_projection as p')
        .leftJoin('engagement_former_professional as f', 'f.professional_id', 'p.scope_id')
        .leftJoin('engagement_review_settings as s', 's.business_id', 'p.business_id')
        .select(['p.scope', 'p.scope_id', 'p.business_id', 'p.sum_12m', 'p.count_12m', 's.show_reviews_on_page as shown'])
        .where('p.count_12m', '>', 0)
        .where('f.professional_id', 'is', null)
        .execute()
    : [];
  if (ratings.length > 0) {
    const visible = new Set((await deps.storefront().visibleBusinesses(tenantId)).map((b) => b.business_id));
    for (const r of ratings) {
      if (!visible.has(binToUuid(r.business_id)) || (r.shown !== null && !r.shown)) continue;
      wanted.set(keyOf(r), { scope: r.scope, scope_id: r.scope_id, average_x10: averageX10(r.sum_12m, r.count_12m), count_12m: r.count_12m });
    }
  }

  const current = await spaces.global.selectFrom('engagement_rating_summary').select(['scope', 'scope_id', 'average_x10', 'count_12m']).where('tenant_id', '=', uuidToBin(tenantId)).execute();
  let changed = 0;
  for (const c of current) {
    const w = wanted.get(keyOf(c));
    if (w && w.average_x10 === c.average_x10 && w.count_12m === c.count_12m) wanted.delete(keyOf(c));
    else if (!w) {
      await spaces.global.deleteFrom('engagement_rating_summary').where('scope', '=', c.scope).where('scope_id', '=', c.scope_id).where('tenant_id', '=', uuidToBin(tenantId)).execute();
      changed += 1;
    }
  }
  for (const w of wanted.values()) {
    const { average_x10, count_12m } = w;
    await spaces.global
      .insertInto('engagement_rating_summary')
      .values({ ...w, tenant_id: uuidToBin(tenantId), updated_at: now })
      .onDuplicateKeyUpdate({ average_x10, count_12m, updated_at: now })
      .execute();
    changed += 1;
  }
  return changed;
}

/** A cada 2 minutos: a vitrine fica no máximo 5 minutos atrás das páginas. */
export const syncRatingSummaryJob = (deps: SummaryDeps): DomainJob => perTenantJob('review-rating-summary', 120_000, (tenantId) => syncRatingSummary(deps, tenantId));

/** Notas dos itens pedidos, para a busca (spec 024). Quem não aparece na vitrine fica de fora da resposta. */
export async function readRatings(spaces: EngagementSpaces, scope: RatingScope, ids: readonly string[]): Promise<readonly (RatingSummary & { readonly id: string })[]> {
  const rows = await spaces.global.selectFrom('engagement_rating_summary').select(['scope_id', 'average_x10', 'count_12m']).where('scope', '=', scope).where('scope_id', 'in', ids.map(uuidToBin)).execute();
  return rows.map((r) => ({ id: binToUuid(r.scope_id), average: r.average_x10 === null ? null : r.average_x10 / 10, count_12m: r.count_12m }));
}

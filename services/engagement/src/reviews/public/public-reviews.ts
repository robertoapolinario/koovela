import type { Kysely } from 'kysely';
import { PlatformErrors } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { StorefrontPort } from '../../clients/ports.ts';
import type { EngagementTenantDb } from '../../db.ts';
import type { Enabled } from '../../release-flag.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { toSummary, type RatingSummary } from '../projections/ratings.ts';
import { editedAfterReply } from '../rules.ts';
import { decodeCursor, encodeCursor } from './cursor.ts';

export interface PublicDeps {
  readonly spaces: EngagementSpaces;
  readonly storefront: () => StorefrontPort;
  readonly enabled: () => Promise<Enabled>;
}

export interface PublicReview {
  readonly review_id: string;
  readonly rating: number;
  readonly tags: readonly string[];
  readonly comment: string;
  readonly author_display: string;
  readonly service_month: string;
  readonly item_id: string;
  /** Nulo quando a pessoa não atende mais no estabelecimento. */
  readonly professional_id: string | null;
  /** Resposta do estabelecimento, se houver; quem a escreveu não aparece. */
  readonly reply?: { readonly body: string };
  /** Vem junto da resposta: o autor mudou a avaliação depois dela (spec 016, casos de borda). */
  readonly edited?: boolean;
}

export interface ReviewPage {
  readonly summary: RatingSummary;
  readonly items: readonly PublicReview[];
  readonly next_cursor: string | null;
}

export interface ReviewFilter {
  readonly branch_id?: string | undefined;
  readonly professional_id?: string | undefined;
  readonly cursor?: string | undefined;
}

export interface PageRatings {
  /** `false`: a página não mostra avaliações (saúde, página fora do ar ou exibição desligada). */
  readonly visible: boolean;
  readonly business: RatingSummary;
  readonly branches: readonly (RatingSummary & { readonly branch_id: string })[];
  readonly professionals: readonly (RatingSummary & { readonly professional_id: string })[];
}

const PAGE_SIZE = 10;
const EMPTY: RatingSummary = { average: null, count_12m: 0 };

type Tenant = Kysely<EngagementTenantDb>;

/** O que qualquer pessoa vê na página do estabelecimento (REQ-AVA-010 a 014). A visibilidade é conferida a cada pedido. */
export class PublicReviews {
  private readonly deps: PublicDeps;

  constructor(deps: PublicDeps) {
    this.deps = deps;
  }

  /** O negócio do slug, se as avaliações dele podem aparecer agora. */
  private async visible(tenantId: string, slug: string): Promise<{ tenant: Tenant; businessId: Buffer } | null> {
    if (!(await this.deps.enabled())(tenantId)) throw PlatformErrors.notFound();
    const business = (await this.deps.storefront().visibleBusinesses(tenantId)).find((b) => b.slug === slug);
    if (!business) return null;
    const tenant = this.deps.spaces.tenant(tenantId);
    const businessId = uuidToBin(business.business_id);
    const settings = await tenant.selectFrom('engagement_review_settings').select('show_reviews_on_page').where('business_id', '=', businessId).executeTakeFirst();
    return settings && !settings.show_reviews_on_page ? null : { tenant, businessId };
  }

  async ratings(tenantId: string, slug: string): Promise<PageRatings> {
    const page = await this.visible(tenantId, slug);
    if (!page) return { visible: false, business: EMPTY, branches: [], professionals: [] };
    const rows = await page.tenant
      .selectFrom('engagement_rating_projection as p')
      .leftJoin('engagement_former_professional as f', 'f.professional_id', 'p.scope_id')
      .select(['p.scope', 'p.scope_id', 'p.sum_12m', 'p.count_12m'])
      .where('p.business_id', '=', page.businessId)
      .where('p.count_12m', '>', 0)
      .where('f.professional_id', 'is', null)
      .execute();
    const of = (scope: string) => rows.filter((r) => r.scope === scope).map((r) => ({ id: binToUuid(r.scope_id), ...toSummary(r.sum_12m, r.count_12m) }));
    const [business] = of('business');
    return {
      visible: true,
      business: business ? { average: business.average, count_12m: business.count_12m } : EMPTY,
      branches: of('branch').map(({ id, ...rating }) => ({ branch_id: id, ...rating })),
      professionals: of('professional').map(({ id, ...rating }) => ({ professional_id: id, ...rating })),
    };
  }

  async list(tenantId: string, slug: string, filter: ReviewFilter): Promise<ReviewPage> {
    const after = filter.cursor === undefined ? undefined : decodeCursor(filter.cursor);
    if (after === null) throw PlatformErrors.validation([{ pointer: '/query/cursor', code: 'invalid_value' }]);
    const none: ReviewPage = { summary: EMPTY, items: [], next_cursor: null };
    const page = await this.visible(tenantId, slug);
    if (!page) return none;
    const { tenant, businessId } = page;
    const branchId = filter.branch_id ? uuidToBin(filter.branch_id) : null;
    const professionalId = filter.professional_id ? uuidToBin(filter.professional_id) : null;
    // Quem saiu não tem mais perfil público.
    if (professionalId && (await tenant.selectFrom('engagement_former_professional').select('professional_id').where('professional_id', '=', professionalId).executeTakeFirst())) return none;

    let query = tenant
      .selectFrom('engagement_review as r')
      .leftJoin('engagement_former_professional as f', 'f.professional_id', 'r.professional_id')
      .leftJoin('engagement_review_reply as a', 'a.review_id', 'r.review_id')
      .select(['r.review_id', 'r.rating', 'r.tags', 'r.comment', 'r.author_display', 'r.service_month', 'r.item_id', 'r.professional_id', 'r.publish_at', 'r.edited_at', 'f.professional_id as former_id', 'a.body as reply_body', 'a.created_at as reply_at'])
      .where('r.business_id', '=', businessId)
      .where('r.state', '=', 'published')
      // Só a nota conta na média, mas não vira item da lista (REQ-AVA-003).
      .where('r.comment', 'is not', null);
    if (branchId) query = query.where('r.branch_id', '=', branchId);
    if (professionalId) query = query.where('r.professional_id', '=', professionalId);
    if (after) {
      query = query.where((eb) => eb.or([eb('r.publish_at', '<', after.publishAt), eb.and([eb('r.publish_at', '=', after.publishAt), eb('r.review_id', '<', uuidToBin(after.reviewId))])]));
    }
    // Com filtro, a nota é a do mais específico: a pessoa, depois a filial.
    const [scope, scopeId] = professionalId ? (['professional', professionalId] as const) : branchId ? (['branch', branchId] as const) : (['business', businessId] as const);
    const [rows, rating] = await Promise.all([
      query.orderBy('r.publish_at', 'desc').orderBy('r.review_id', 'desc').limit(PAGE_SIZE + 1).execute(),
      tenant.selectFrom('engagement_rating_projection').select(['sum_12m', 'count_12m']).where('scope', '=', scope).where('scope_id', '=', scopeId).where('business_id', '=', businessId).executeTakeFirst(),
    ]);
    const shown = rows.slice(0, PAGE_SIZE);
    const last = shown.at(-1);
    return {
      summary: rating ? toSummary(rating.sum_12m, rating.count_12m) : EMPTY,
      items: shown.map((r) => ({
        review_id: binToUuid(r.review_id),
        rating: r.rating,
        tags: (typeof r.tags === 'string' ? JSON.parse(r.tags) : r.tags) as string[],
        comment: r.comment as string,
        author_display: r.author_display,
        service_month: r.service_month,
        item_id: binToUuid(r.item_id),
        professional_id: r.professional_id && !r.former_id ? binToUuid(r.professional_id) : null,
        ...(r.reply_body === null ? {} : { reply: { body: r.reply_body }, edited: editedAfterReply(r.edited_at, r.reply_at) }),
      })),
      next_cursor: rows.length > PAGE_SIZE && last ? encodeCursor({ publishAt: last.publish_at as Date, reviewId: binToUuid(last.review_id) }) : null,
    };
  }
}

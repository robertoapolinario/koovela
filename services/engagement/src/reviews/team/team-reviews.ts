import type { Kysely } from 'kysely';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { EngagementTenantDb } from '../../db.ts';
import { toSummary, type RatingSummary } from '../projections/ratings.ts';
import { replyView, type ReplyView } from '../replies/replies.ts';
import type { ReportView } from '../reports/reports.ts';
import { editedAfterReply, twelveMonthsBefore } from '../rules.ts';
import { replyRole, withinReach, type Reach } from './reach.ts';

export interface TeamFilter {
  readonly branch_id?: string | undefined;
  readonly professional_id?: string | undefined;
  readonly rating_lte?: number | undefined;
  readonly unanswered?: boolean | undefined;
  /** Período em que a avaliação foi enviada: de `from`, inclusive, até antes de `to`. */
  readonly from?: Date | undefined;
  readonly to?: Date | undefined;
  readonly cursor?: string | undefined;
}

export interface TeamReview {
  readonly review_id: string;
  readonly rating: number;
  readonly tags: readonly string[];
  readonly comment: string | null;
  readonly author_display: string;
  readonly created_at: string;
  readonly state: string;
  /** Quando aparece na página; nulo em saúde, que nunca é pública. */
  readonly publish_at: string | null;
  readonly edited: boolean;
  readonly branch_id: string;
  readonly item_id: string;
  readonly professional_id: string | null;
  readonly reply: ReplyView | null;
  /** Quem pediu pode responder agora, ou ainda corrigir a resposta. */
  readonly can_reply: boolean;
  /** Quem pediu pode denunciar agora; só aparece quando pode. */
  readonly can_report?: true;
  /** A última denúncia, com a decisão quando houver. */
  readonly report?: ReportView;
}

export interface TeamReviewPage {
  readonly summary: RatingSummary & { readonly distribution: readonly { readonly rating: number; readonly count: number }[] };
  readonly professionals: readonly (RatingSummary & { readonly professional_id: string })[];
  readonly unanswered_count: number;
  readonly items: readonly TeamReview[];
  readonly next_cursor: string | null;
}

const PAGE_SIZE = 20;
const RATINGS = [5, 4, 3, 2, 1] as const;

interface Tally {
  sum: number;
  count: number;
}

/** Avaliações do estabelecimento para a equipe (P24, K05): todas, menos as removidas e as retidas na moderação, dentro do alcance de quem pede. */
export async function listTeamReviews(tenant: Kysely<EngagementTenantDb>, reach: Reach, filter: TeamFilter, now: Date): Promise<TeamReviewPage> {
  const all = tenant.selectFrom('engagement_review as r').where('r.state', 'not in', ['removed', 'held']).where(withinReach(reach));
  const inBranch = filter.branch_id ? all.where('r.branch_id', '=', uuidToBin(filter.branch_id)) : all;
  let scoped = filter.professional_id ? inBranch.where('r.professional_id', '=', uuidToBin(filter.professional_id)) : inBranch;
  if (filter.from) scoped = scoped.where('r.created_at', '>=', filter.from);
  if (filter.to) scoped = scoped.where('r.created_at', '<', filter.to);

  let page = scoped.leftJoin('engagement_review_reply as a', 'a.review_id', 'r.review_id');
  if (filter.rating_lte) page = page.where('r.rating', '<=', filter.rating_lte);
  if (filter.unanswered !== undefined) page = page.where('a.review_id', filter.unanswered ? 'is' : 'is not', null);
  // O id é ordenado no tempo: serve de ordem e de posição da página.
  if (filter.cursor) page = page.where('r.review_id', '<', uuidToBin(filter.cursor));

  const [rows, tallies, unanswered] = await Promise.all([
    page
      .selectAll('r')
      .select(['a.body as reply_body', 'a.author_role as reply_role', 'a.created_at as reply_at', 'a.editable_until as reply_editable_until'])
      .orderBy('r.review_id', 'desc')
      .limit(PAGE_SIZE + 1)
      .execute(),
    inBranch
      .where('r.state', 'in', ['published', 'private'])
      // A de saúde não tem data de publicação: conta a partir do envio.
      .where((eb) => eb(eb.fn.coalesce('r.publish_at', 'r.created_at'), '>', twelveMonthsBefore(now)))
      .select((eb) => ['r.professional_id', 'r.rating', eb.fn.countAll<string>().as('count')])
      .groupBy(['r.professional_id', 'r.rating'])
      .execute(),
    scoped
      .leftJoin('engagement_review_reply as a', 'a.review_id', 'r.review_id')
      .where('a.review_id', 'is', null)
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow(),
  ]);

  const byRating = new Map<number, number>();
  const byProfessional = new Map<string, Tally>();
  for (const row of tallies) {
    const count = Number(row.count);
    const professionalId = row.professional_id ? binToUuid(row.professional_id) : null;
    if (professionalId) {
      const tally = byProfessional.get(professionalId) ?? { sum: 0, count: 0 };
      byProfessional.set(professionalId, { sum: tally.sum + row.rating * count, count: tally.count + count });
    }
    if (!filter.professional_id || filter.professional_id === professionalId) byRating.set(row.rating, (byRating.get(row.rating) ?? 0) + count);
  }
  const distribution = RATINGS.map((rating) => ({ rating, count: byRating.get(rating) ?? 0 }));

  const shown = rows.slice(0, PAGE_SIZE);
  const reports = await latestReports(tenant, shown.map((r) => r.review_id));
  const last = shown.at(-1);
  return {
    summary: {
      ...toSummary(distribution.reduce((sum, d) => sum + d.rating * d.count, 0), distribution.reduce((sum, d) => sum + d.count, 0)),
      distribution,
    },
    professionals: [...byProfessional].map(([professional_id, t]) => ({ professional_id, ...toSummary(t.sum, t.count) })).sort((a, b) => b.count_12m - a.count_12m),
    unanswered_count: Number(unanswered.count),
    items: shown.map((r) => {
      const role = replyRole(reach, r);
      const report = reports.get(binToUuid(r.review_id));
      const reply =
        r.reply_at && r.reply_editable_until && r.reply_body !== null && r.reply_role ? replyView({ body: r.reply_body, author_role: r.reply_role, created_at: r.reply_at, editable_until: r.reply_editable_until }) : null;
      return {
        review_id: binToUuid(r.review_id),
        rating: r.rating,
        tags: (typeof r.tags === 'string' ? JSON.parse(r.tags) : r.tags) as string[],
        comment: r.comment,
        author_display: r.author_display,
        created_at: r.created_at.toISOString(),
        state: r.state,
        publish_at: r.publish_at?.toISOString() ?? null,
        edited: editedAfterReply(r.edited_at, r.reply_at),
        branch_id: binToUuid(r.branch_id),
        item_id: binToUuid(r.item_id),
        professional_id: r.professional_id ? binToUuid(r.professional_id) : null,
        reply,
        can_reply: role !== null && (!r.reply_editable_until || now < r.reply_editable_until),
        ...(role !== null && r.state === 'published' && report?.state !== 'open' ? { can_report: true as const } : {}),
        ...(report ? { report } : {}),
      };
    }),
    next_cursor: rows.length > PAGE_SIZE && last ? binToUuid(last.review_id) : null,
  };
}

async function latestReports(tenant: Kysely<EngagementTenantDb>, reviewIds: readonly Buffer[]): Promise<Map<string, ReportView>> {
  if (reviewIds.length === 0) return new Map();
  const rows = await tenant.selectFrom('engagement_review_report').selectAll().where('review_id', 'in', reviewIds).orderBy('created_at').execute();
  // Em ordem: a última de cada avaliação é a que fica.
  return new Map(rows.map((r) => [binToUuid(r.review_id), { reason: r.reason, state: r.state, due_at: r.due_at.toISOString(), decision_note: r.decision_note }]));
}

import { AppError, PlatformErrors } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { ReportReason } from '../../db.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { enqueueReportOpened } from '../events.ts';
import { decisionDue, openReport, syncQueue } from '../moderation/queue.ts';
import { reaches, replyRole, type Reach } from '../team/reach.ts';

export const REPORT_REASONS = ['offensive', 'personal_data', 'health_data', 'unrelated', 'conflict_of_interest', 'spam'] as const satisfies readonly ReportReason[];

interface ReportInput {
  readonly tenantId: string;
  readonly accountId: string;
  readonly reach: Reach;
  readonly reviewId: string;
  readonly reason: ReportReason;
  readonly note: string | null;
}

export interface ReportView {
  readonly reason: ReportReason;
  readonly state: string;
  readonly due_at: string;
  /** Motivo da decisão, quando já houver. */
  readonly decision_note: string | null;
}

/** Denúncia do estabelecimento: a avaliação continua visível até a decisão (REQ-AVA-032). */
export async function reportReview(spaces: EngagementSpaces, input: ReportInput, now: Date): Promise<ReportView> {
  const dueAt = decisionDue(now);
  const reviewId = uuidToBin(input.reviewId);
  const view = await spaces.tenant(input.tenantId).transaction().execute(async (trx) => {
    const review = await trx.selectFrom('engagement_review').selectAll().where('review_id', '=', reviewId).forUpdate().executeTakeFirst();
    if (!review || review.state === 'removed' || review.state === 'held' || !reaches(input.reach, review)) throw PlatformErrors.notFound();
    if (!replyRole(input.reach, review)) throw new AppError('authz.forbidden', 403);
    if (review.state !== 'published') throw new AppError('review.not_published', 409);
    if (await openReport(trx, reviewId)) throw new AppError('review.already_reported', 409);

    const id = newId();
    const report = { report_id: uuidToBin(id), review_id: reviewId, reporter_id: uuidToBin(input.accountId), reason: input.reason, note: input.note, due_at: dueAt, state: 'open' as const, created_at: now };
    await trx.insertInto('engagement_review_report').values(report).execute();
    await enqueueReportOpened(trx, input.tenantId, { reportId: id, reviewId: input.reviewId, reason: input.reason, dueAt });
    return { reason: report.reason, state: report.state, due_at: dueAt.toISOString(), decision_note: null };
  });
  await syncQueue(spaces, input.tenantId, reviewId, { kind: 'reported', dueAt });
  return view;
}

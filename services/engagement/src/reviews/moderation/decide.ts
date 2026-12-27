import { AppError, PlatformErrors } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { HoldReason, ModerationDecision, ReportReason } from '../../db.ts';
import type { Enabled } from '../../release-flag.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { announceReview, enqueueDecision } from '../events.ts';
import { applyRating } from '../projections/ratings.ts';
import { hasPersonalData } from '../screening/personal-data.ts';
import { recordModerationAudit, type AdminCaller } from './audit.ts';
import { openReport, syncQueue } from './queue.ts';

interface DecisionInput {
  readonly reviewId: string;
  readonly decision: ModerationDecision;
  readonly reason: string;
}

/**
 * Decide uma avaliação retida ou denunciada: ela aparece (ou continua) como está, ou sai inteira. O texto nunca é
 * editado (D66). A decisão e o motivo ficam registrados e são avisados aos dois lados (REQ-AVA-033).
 */
export async function decideModeration(deps: { readonly spaces: EngagementSpaces; readonly enabled: Enabled }, caller: AdminCaller, input: DecisionInput, now: Date): Promise<void> {
  // O motivo vai por e-mail aos dois lados: não pode repetir o dado pessoal que motivou a retenção.
  if (hasPersonalData(input.reason)) throw PlatformErrors.validation([{ pointer: '/body/reason', code: 'personal_data' }]);
  const { spaces } = deps;
  const reviewId = uuidToBin(input.reviewId);
  const queued = await spaces.global.selectFrom('engagement_moderation_queue').select('tenant_id').where('review_id', '=', reviewId).executeTakeFirst();
  const tenantId = queued && binToUuid(queued.tenant_id);
  if (!tenantId || !deps.enabled(tenantId)) throw PlatformErrors.notFound();

  await spaces.tenant(tenantId).transaction().execute(async (trx) => {
    const review = await trx.selectFrom('engagement_review').selectAll().where('review_id', '=', reviewId).forUpdate().executeTakeFirst();
    const report = await openReport(trx, reviewId);
    const held = review?.state === 'held';
    if (!review || review.state === 'removed' || !(held || report)) throw PlatformErrors.notFound();
    if (input.decision !== 'remove' && (input.decision === 'publish') !== held) throw new AppError('review.moderation_changed', 409);

    const basis: HoldReason | ReportReason | null | undefined = held ? review.hold_reason : report?.reason;
    if (!basis) throw new Error('avaliação na fila sem motivo');
    if (input.decision === 'remove') {
      await trx.updateTable('engagement_review').set({ state: 'removed', removed_by: 'moderation', removed_at: now, hold_reason: null }).where('review_id', '=', reviewId).execute();
      if (review.state === 'published') await applyRating(trx, review, { sum: -review.rating, count: -1 }, now);
      await announceReview(trx, tenantId, review, 'removed');
    } else if (held) {
      // Quem já passou das 48 h é publicada na rodada seguinte da publicação.
      await trx.updateTable('engagement_review').set({ state: review.publish_at ? 'scheduled' : 'private', hold_reason: null, announced: true }).where('review_id', '=', reviewId).execute();
      await announceReview(trx, tenantId, review, review.announced ? 'edited' : 'submitted');
    }
    if (report) {
      await trx
        .updateTable('engagement_review_report')
        .set({ state: input.decision === 'remove' ? 'upheld' : 'rejected', moderator_id: uuidToBin(caller.accountId), decision_note: input.reason, decided_at: now })
        .where('report_id', '=', report.report_id)
        .execute();
    }
    await trx
      .insertInto('engagement_review_decision')
      .values({
        decision_id: uuidToBin(newId()),
        review_id: reviewId,
        report_id: report?.report_id ?? null,
        moderator_id: uuidToBin(caller.accountId),
        decision: input.decision,
        basis,
        reason: input.reason,
        rating: review.rating,
        comment: review.comment,
        created_at: now,
      })
      .execute();
    await enqueueDecision(trx, tenantId, {
      reviewId: input.reviewId,
      reportId: report ? binToUuid(report.report_id) : null,
      appointmentId: binToUuid(review.appointment_id),
      branchId: binToUuid(review.branch_id),
      decision: input.decision,
      reason: input.reason,
    });
    await recordModerationAudit(trx, caller, {
      action: 'admin.review.moderate',
      target: { type: 'engagement_review', id: input.reviewId },
      tenantId,
      justification: input.reason,
      details: { decision: input.decision, basis, ...(report ? { report_id: binToUuid(report.report_id) } : {}) },
    });
  });
  await syncQueue(spaces, tenantId, reviewId, null);
}

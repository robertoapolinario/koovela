import { AppError, PlatformErrors } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { enqueueReplyPosted } from '../events.ts';
import { REPLY_EDIT_MS } from '../rules.ts';
import { reaches, replyRole, type Reach } from '../team/reach.ts';

export interface ReplyView {
  readonly body: string;
  readonly author_role: string;
  readonly created_at: string;
  readonly editable_until: string;
}

interface ReplyInput {
  readonly tenantId: string;
  readonly accountId: string;
  readonly reach: Reach;
  readonly reviewId: string;
  readonly body: string;
}

/** Responde a avaliação ou corrige a resposta dentro de 24 h (REQ-AVA-020). A avaliação em si nunca muda aqui (REQ-AVA-022). */
export async function replyToReview(spaces: EngagementSpaces, input: ReplyInput, now: Date): Promise<ReplyView> {
  return spaces.tenant(input.tenantId).transaction().execute(async (trx) => {
    const reviewId = uuidToBin(input.reviewId);
    // A trava na avaliação põe em fila duas respostas ao mesmo tempo e a remoção pelo autor.
    const review = await trx.selectFrom('engagement_review').selectAll().where('review_id', '=', reviewId).forUpdate().executeTakeFirst();
    if (!review || ['removed', 'held'].includes(review.state) || !reaches(input.reach, review)) throw PlatformErrors.notFound();
    const role = replyRole(input.reach, review);
    if (!role) throw new AppError('authz.forbidden', 403);

    const text = { author_id: uuidToBin(input.accountId), author_role: role, body: input.body, updated_at: now };
    const existing = await trx.selectFrom('engagement_review_reply').selectAll().where('review_id', '=', reviewId).executeTakeFirst();
    if (existing) {
      if (now >= existing.editable_until) throw new AppError('review.reply_locked', 409);
      await trx.updateTable('engagement_review_reply').set(text).where('review_id', '=', reviewId).execute();
      return replyView({ ...existing, ...text });
    }
    const reply = { ...text, review_id: reviewId, created_at: now, editable_until: new Date(now.getTime() + REPLY_EDIT_MS) };
    await trx.insertInto('engagement_review_reply').values(reply).execute();
    await enqueueReplyPosted(trx, input.tenantId, { reviewId: input.reviewId, appointmentId: binToUuid(review.appointment_id), consumerId: binToUuid(review.consumer_id) });
    return replyView(reply);
  });
}

export const replyView = (r: { readonly body: string; readonly author_role: string; readonly created_at: Date; readonly editable_until: Date }): ReplyView => ({
  body: r.body,
  author_role: r.author_role,
  created_at: r.created_at.toISOString(),
  editable_until: r.editable_until.toISOString(),
});

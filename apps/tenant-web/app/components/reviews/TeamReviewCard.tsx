import { useId, useState, type FormEvent } from 'react';
import { formatDeadline, formatReviewDay, t } from '@koovela/i18n';
import { replyToReview, type TeamReview } from '@koovela/sdk/reviews';
import { Alert, Avatar, Button, Icon, Stars } from '@koovela/ui-web';
import { problemDetail } from '../../business.ts';
import { ReportDialog } from './ReportDialog.tsx';

const REPLY_MAX = 1000;
const ANONYMOUS = t('review.anonymous');

export interface TeamReviewCardProps {
  readonly review: TeamReview;
  /** Serviço e, no painel, quem atendeu; o que saiu do catálogo ou da equipe fica sem nome. */
  readonly caption: readonly (string | undefined)[];
  readonly timeZone?: string | undefined;
  /** A avaliação com a resposta ou a denúncia nova. */
  readonly onChanged: (review: TeamReview) => void;
}

/** Uma avaliação para a equipe, com a resposta (P24 202:16956; KD5 204:9623). Na avaliação em si, só dá para denunciar (REQ-AVA-022 e 032). */
export function TeamReviewCard({ review, caption, timeZone, onChanged }: TeamReviewCardProps) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(review.reply?.body ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const isPrivate = review.state === 'private';
  const { reply, report } = review;
  const [reporting, setReporting] = useState(false);

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    const r = await replyToReview(review.review_id, { body: body.trim() }).catch(() => undefined);
    setBusy(false);
    if (r?.status !== 200) return setError(problemDetail(r?.data, t('review.team_reply_failed')));
    setEditing(false);
    onChanged({ ...review, reply: r.data });
  }

  return (
    <li className="kv-review-card" data-testid="team-review">
      <div className="kv-review-card-head">
        <div className="kv-team-review-author">
          <Avatar name={review.author_display === ANONYMOUS ? 'Koovela' : review.author_display} />
          <div>
            <strong>{review.author_display}</strong>
            <p>{[...caption, formatReviewDay(review.created_at, { timeZone }), review.edited && t('review.public_edited')].filter(Boolean).join(' · ')}</p>
          </div>
        </div>
        <Stars value={review.rating} label={t('review.public_item_rating', { count: review.rating })} />
      </div>
      {review.comment ? <p className="kv-review-text">{review.comment}</p> : null}
      {review.tags.length > 0 ? (
        <ul className="kv-plain kv-chip-group">
          {review.tags.map((tag) => (
            <li key={tag} className="kv-tag">
              {t(`review.tag_${tag}`)}
            </li>
          ))}
        </ul>
      ) : null}
      {isPrivate ? <p className="kv-muted">{t('review.team_private')}</p> : null}
      {review.state === 'scheduled' && review.publish_at ? <p className="kv-muted">{t('review.team_scheduled', { date: formatReviewDay(review.publish_at, { timeZone }) })}</p> : null}

      {reply && !editing ? (
        <div className="kv-review-reply" data-testid="team-reply">
          <p className="kv-review-text">{reply.body}</p>
          {review.can_reply ? (
            <div className="kv-split">
              <small>{t('review.team_reply_until', { date: formatReviewDay(reply.editable_until, { timeZone, time: true }) })}</small>
              <Button type="button" variant="ghost" onClick={() => setEditing(true)}>
                {t('review.team_reply_edit')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {review.can_reply && (!reply || editing) ? (
        <form className="kv-team-review-reply" onSubmit={send}>
          <label className="kv-visually-hidden" htmlFor={`${id}-reply`}>
            {t('review.team_reply_field', { author: review.author_display })}
          </label>
          <textarea
            id={`${id}-reply`}
            className="kv-textarea"
            rows={editing ? 3 : 1}
            maxLength={REPLY_MAX}
            required
            aria-describedby={`${id}-who`}
            placeholder={t(isPrivate ? 'review.team_reply_placeholder_private' : 'review.team_reply_placeholder')}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          {editing ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setBody(reply?.body ?? '');
                setEditing(false);
              }}
            >
              {t('review.team_reply_cancel')}
            </Button>
          ) : null}
          <Button type="submit" variant="dark" loading={busy} disabled={busy || !body.trim()}>
            {t(editing ? 'review.team_reply_save' : 'review.team_reply')}
          </Button>
          <small id={`${id}-who`}>{t(isPrivate ? 'review.team_reply_private' : 'review.team_reply_public')}</small>
        </form>
      ) : null}
      {error ? <Alert tone="error" title={error} /> : null}

      {report?.state === 'open' ? (
        <p className="kv-review-reported" role="status">
          <Icon name="clock" />
          {t('review.reported_open', { reason: t(`review.report_${report.reason}`), date: formatDeadline(report.due_at) })}
        </p>
      ) : null}
      {report?.state === 'rejected' ? <p className="kv-muted">{t('review.reported_kept', { note: report.decision_note })}</p> : null}
      {review.can_report ? (
        <button type="button" className="kv-review-report" onClick={() => setReporting(true)}>
          <Icon name="flag" />
          {t('review.report')}
        </button>
      ) : null}
      {reporting ? (
        <ReportDialog
          review={review}
          timeZone={timeZone}
          onClose={() => setReporting(false)}
          onReported={(opened) => {
            setReporting(false);
            const { can_report: _, ...rest } = review;
            onChanged({ ...rest, report: opened });
          }}
        />
      ) : null}
    </li>
  );
}

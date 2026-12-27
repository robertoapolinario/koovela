import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { formatReviewDay, t } from '@koovela/i18n';
import { reportReview, type ReportReason, type ReviewReport, type TeamReview } from '@koovela/sdk/reviews';
import { Alert, Button, Icon } from '@koovela/ui-web';
import { problemDetail } from '../../business.ts';

const REASONS: readonly ReportReason[] = ['offensive', 'personal_data', 'health_data', 'unrelated', 'conflict_of_interest', 'spam'];
const NOTE_MAX = 500;

interface ReportDialogProps {
  readonly review: TeamReview;
  readonly timeZone?: string | undefined;
  readonly onClose: () => void;
  readonly onReported: (report: ReviewReport) => void;
}

/** Denúncia de uma avaliação publicada (P24 202:17208; REQ-AVA-032): motivo da lista e detalhe opcional. */
export function ReportDialog({ review, timeZone, onClose, onReported }: ReportDialogProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState<ReportReason>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!reason) return;
    setBusy(true);
    setError(undefined);
    const r = await reportReview(review.review_id, { reason, ...(note.trim() ? { note: note.trim() } : {}) }).catch(() => undefined);
    setBusy(false);
    if (r?.status !== 201) return setError(problemDetail(r?.data, t('review.report_failed')));
    onReported(r.data);
  }

  return (
    <dialog ref={dialog} className="kv-report-dialog" aria-labelledby={`${id}-title`} onClose={onClose}>
      <form onSubmit={send}>
        <div className="kv-split">
          <h2 id={`${id}-title`}>{t('review.report_title')}</h2>
          <button type="button" className="kv-report-close" aria-label={t('review.report_close')} onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        <div className="kv-quote">
          <small>{t('review.report_quote', { author: review.author_display, count: review.rating, date: formatReviewDay(review.created_at, { timeZone }) })}</small>
          {review.comment ? <p className="kv-review-text">{review.comment}</p> : null}
        </div>
        <fieldset className="kv-report-reasons">
          <legend>{t('review.report_reason')}</legend>
          {REASONS.map((r) => (
            <label key={r}>
              <input type="radio" name="reason" value={r} required checked={reason === r} onChange={() => setReason(r)} />
              {t(`review.report_${r}`)}
            </label>
          ))}
        </fieldset>
        <div className="kv-report-note">
          <label htmlFor={`${id}-note`}>{t('review.report_note')}</label>
          <textarea id={`${id}-note`} className="kv-textarea" rows={2} maxLength={NOTE_MAX} value={note} aria-describedby={`${id}-rule`} onChange={(e) => setNote(e.target.value)} />
        </div>
        <p id={`${id}-rule`} className="kv-muted">
          {t('review.report_rule')}
        </p>
        {error ? <Alert tone="error" title={error} /> : null}
        <div className="kv-actions-end">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('review.report_cancel')}
          </Button>
          <Button type="submit" loading={busy} disabled={busy || !reason}>
            {t('review.report_send')}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

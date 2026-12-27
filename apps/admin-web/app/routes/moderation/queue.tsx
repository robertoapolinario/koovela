import { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { daysLate, formatDeadline, formatServiceMonth, t } from '@koovela/i18n';
import { decideModeration, listModerationQueue, type ListModerationQueueKind, type ModerationItem, type ModerationQueue } from '@koovela/sdk/reviews';
import { Alert, Button, Chip, EmptyState, Icon, Skeleton, Stars } from '@koovela/ui-web';

/**
 * G30 · Moderação de avaliações (spec 016, REQ-AVA-033; Figma 203:12891): as retidas pela triagem e as denunciadas,
 * com o prazo. A decisão libera, mantém ou remove a avaliação inteira; o texto nunca é editado (D66).
 */
export const meta = () => [{ title: `${t('admin.moderation.title')} · Koovela` }];

const REASON_MAX = 1000;
type Decision = 'publish' | 'keep' | 'remove';
/** Só a retida pode ser publicada; a denunciada já está no ar. */
const DECISIONS: Readonly<Record<ModerationItem['kind'], readonly Decision[]>> = { held: ['publish', 'remove'], reported: ['keep', 'remove'] };
type Loaded = ModerationQueue | 'loading' | 'failed' | 'unavailable';

export default function Moderation() {
  const [kind, setKind] = useState<ListModerationQueueKind>();
  const [queue, setQueue] = useState<Loaded>('loading');
  const [notice, setNotice] = useState<string>();

  const load = useCallback(async () => {
    const r = await listModerationQueue(kind ? { kind } : undefined).catch(() => undefined);
    setQueue(r?.status === 200 ? r.data : r?.status === 404 ? 'unavailable' : 'failed');
  }, [kind]);
  useEffect(() => {
    void load();
  }, [load]);

  const { held, reported } = typeof queue === 'object' ? queue.counts : { held: 0, reported: 0 };
  return (
    <section className="kv-moderation" data-screen-code="G30">
      <div>
        <h1>{t('admin.moderation.title')}</h1>
        <p>{t('admin.moderation.subtitle')}</p>
      </div>
      <div className="kv-chip-group" role="group" aria-label={t('admin.moderation.filters')}>
        <Chip label={t('admin.moderation.all', { count: held + reported })} selected={!kind} onClick={() => setKind(undefined)} />
        <Chip label={t('admin.moderation.reported_filter', { count: reported })} selected={kind === 'reported'} onClick={() => setKind('reported')} />
        <Chip label={t('admin.moderation.held_filter', { count: held })} selected={kind === 'held'} onClick={() => setKind('held')} />
        <Link className="kv-chip" to="/moderation/terms">
          {t('admin.moderation.terms_tab')}
        </Link>
      </div>
      {notice ? <Alert tone="success" title={notice} /> : null}

      {queue === 'loading' ? (
        <Skeleton shape="card" />
      ) : queue === 'unavailable' ? (
        <EmptyState icon="message" title={t('admin.moderation.unavailable')} />
      ) : queue === 'failed' ? (
        <Alert tone="error" title={t('admin.moderation.failed')}>
          <Button type="button" variant="secondary" onClick={() => void load()}>
            {t('admin.moderation.retry')}
          </Button>
        </Alert>
      ) : queue.items.length === 0 ? (
        <EmptyState icon="check" title={t('admin.moderation.empty_title')}>
          {t('admin.moderation.empty')}
        </EmptyState>
      ) : (
        <ul className="kv-plain kv-moderation-list">
          {queue.items.map((item) => (
            <ModerationCard
              key={item.review_id}
              item={item}
              onDecided={(decision) => {
                setNotice(t(`admin.moderation.${decision}_done`));
                void load();
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function ModerationCard({ item, onDecided }: { readonly item: ModerationItem; readonly onDecided: (decision: Decision) => void }) {
  const id = useId();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<Decision>();
  const [error, setError] = useState<string>();
  const late = daysLate(item.due_at);
  const place = [item.business_name, item.branch_name].filter(Boolean).join(', ');

  async function decide(decision: Decision) {
    setBusy(decision);
    setError(undefined);
    const r = await decideModeration(item.review_id, { decision, reason: reason.trim() }).catch(() => undefined);
    setBusy(undefined);
    if (r?.status === 204) return onDecided(decision);
    setError(r?.status === 400 ? t('admin.moderation.reason_invalid') : ((r?.data as { detail?: string } | undefined)?.detail ?? t('admin.moderation.failed')));
  }

  return (
    <li className="kv-review-card" data-testid="moderation-item">
      <div className="kv-review-card-head">
        <div className="kv-chip-group">
          <span className="kv-tag" data-tone={item.kind === 'held' ? 'info' : 'warning'}>
            {t(`admin.moderation.${item.kind}`)}
          </span>
          <span className="kv-tag">{t(`admin.moderation.reasons.${item.reason}`)}</span>
        </div>
        <p className="kv-moderation-due" data-late={late > 0}>
          <Icon name="clock" />
          {late > 0 ? t('admin.moderation.late', { count: late }) : t('admin.moderation.due', { date: formatDeadline(item.due_at) })}
        </p>
      </div>
      <p className="kv-moderation-who">
        <Stars value={item.rating} label={t('review.public_item_rating', { count: item.rating })} />
        {[item.author_display, place, item.professional_name, formatServiceMonth(item.service_month)].filter(Boolean).join(' · ')}
      </p>
      <p className="kv-review-text">{item.comment ?? t('admin.moderation.no_comment')}</p>
      {item.report_note ? (
        <div className="kv-quote">
          <small>{t('admin.moderation.report_note')}</small>
          <p className="kv-review-text">{item.report_note}</p>
        </div>
      ) : null}
      <div className="kv-moderation-decision">
        <div>
          <label htmlFor={`${id}-reason`}>{t('admin.moderation.reason')}</label>
          <textarea id={`${id}-reason`} className="kv-textarea" rows={1} maxLength={REASON_MAX} required placeholder={t('admin.moderation.reason_placeholder')} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        {DECISIONS[item.kind].map((decision) => (
          <Button key={decision} type="button" variant={decision === 'remove' ? 'primary' : 'secondary'} loading={busy === decision} disabled={Boolean(busy) || !reason.trim()} onClick={() => void decide(decision)}>
            {t(`admin.moderation.${decision}`)}
          </Button>
        ))}
      </div>
      {error ? <Alert tone="error" title={error} /> : null}
    </li>
  );
}

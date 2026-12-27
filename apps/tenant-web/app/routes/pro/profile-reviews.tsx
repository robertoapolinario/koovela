import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { formatAverage, t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { loadItemNames } from '@koovela/sdk/names';
import { getMyProProfile } from '@koovela/sdk/workforce';
import { Alert, Button, Chip, EmptyScreen, EmptyState, Skeleton } from '@koovela/ui-web';
import { TeamReviewCard } from '../../components/reviews/TeamReviewCard.tsx';
import { useNames, useTeamReviews, type TeamReviewFilter } from '../../components/reviews/use-team-reviews.ts';

export const meta = () => [{ title: `${t('review.own_title')} · Koovela` }];

/** KD5 › Minhas avaliações: as dos próprios atendimentos, com a resposta (spec 016 US3, T025; Figma 204:9623). */
export default function OwnReviewsRoute() {
  return useFlag('engagement.reviews') ? <OwnReviews /> : <EmptyScreen code="KD5-reviews" title={t('review.own_title')} />;
}

function OwnReviews() {
  const [unanswered, setUnanswered] = useState(false);
  const [professionalId, setProfessionalId] = useState<string>();
  const [unknown, setUnknown] = useState(false);
  // Quem atende e também gere a unidade alcança mais avaliações; aqui, só as próprias.
  const identify = useCallback(async () => {
    setUnknown(false);
    const r = await getMyProProfile().catch(() => undefined);
    if (r?.status === 200) setProfessionalId(r.data.professional_id);
    else setUnknown(true);
  }, []);
  useEffect(() => {
    void identify();
  }, [identify]);

  const filter = useMemo<TeamReviewFilter | undefined>(() => (professionalId ? { professional_id: professionalId, ...(unanswered ? { unanswered: true } : {}) } : undefined), [professionalId, unanswered]);
  const list = useTeamReviews(filter);
  const { page, busy, more, replied } = list;
  const failed = unknown || list.failed;
  const retry = () => (unknown ? void identify() : list.retry());
  const itemNames = useNames(loadItemNames);
  const summary = page?.summary;

  return (
    <section className="kv-team-reviews" data-screen-code="KD5-reviews">
      <Link to="/pro/profile" className="kv-back">
        {t('review.own_back')}
      </Link>
      <div>
        <h1>{t('review.own_title')}</h1>
        {summary ? (
          <p className="kv-muted">{summary.average === null ? t('review.public_few_title') : t('review.own_summary', { average: formatAverage(summary.average), count: summary.count_12m })}</p>
        ) : null}
      </div>
      <div className="kv-chip-group" role="group" aria-label={t('review.team_quick_filters')}>
        <Chip label={t('review.team_all')} selected={!unanswered} onClick={() => setUnanswered(false)} />
        <Chip label={t('review.team_unanswered', { count: page?.unanswered_count ?? 0 })} selected={unanswered} onClick={() => setUnanswered(true)} />
      </div>
      {failed ? (
        <Alert tone="error" title={t('review.team_failed')}>
          <Button type="button" variant="secondary" onClick={retry}>
            {t('review.team_retry')}
          </Button>
        </Alert>
      ) : null}
      {!page && !failed ? <Skeleton shape="card" /> : null}
      {page?.items.length === 0 ? <EmptyState title={t('review.team_empty_title')}>{t('review.team_empty')}</EmptyState> : null}
      <ul className="kv-plain kv-stack" aria-busy={busy}>
        {page?.items.map((r) => (
          <TeamReviewCard key={r.review_id} review={r} caption={[itemNames[r.item_id]]} onReplied={replied} />
        ))}
      </ul>
      {page?.next_cursor ? (
        <Button type="button" variant="secondary" loading={busy} disabled={busy} onClick={more}>
          {t('review.public_more')}
        </Button>
      ) : null}
    </section>
  );
}

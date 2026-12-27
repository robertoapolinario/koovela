import { useEffect, useMemo, useState } from 'react';
import { formatAverage, t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { loadItemNames, loadProfessionalNames, type Names } from '@koovela/sdk/names';
import { getReviewSettings, setReviewSettings, type ReviewSettings, type TeamReviewPage } from '@koovela/sdk/reviews';
import { Alert, Avatar, Button, Chip, EmptyScreen, EmptyState, ProgressBar, Skeleton, Stars, Switch } from '@koovela/ui-web';
import { useCurrentBusiness } from '../business.ts';
import { TeamReviewCard } from '../components/reviews/TeamReviewCard.tsx';
import { useNames, useTeamReviews, type TeamReviewFilter } from '../components/reviews/use-team-reviews.ts';

const ALL = '';
const DAY_MS = 86_400_000;
const PERIODS = ['30', '90', '365'] as const;
const QUICK = ['all', 'unanswered', 'low'] as const;
const LOW_RATING = 3;
type Quick = (typeof QUICK)[number];

export const meta = () => [{ title: `${t('review.team_title')} · Koovela` }];

/** P24 · Avaliações e respostas (spec 016 US3, T025; REQ-AVA-010, 020 e 021; Figma 202:16956). */
export default function ReviewsRoute() {
  return useFlag('engagement.reviews') ? <Reviews /> : <EmptyScreen code="P24" title={t('nav.tenant.reviews')} />;
}

function Reviews() {
  const { business, branches } = useCurrentBusiness();
  const itemNames = useNames(loadItemNames);
  const names = useNames(loadProfessionalNames);
  const [branchId, setBranchId] = useState(ALL);
  const [professionalId, setProfessionalId] = useState(ALL);
  const [days, setDays] = useState(ALL);
  const [quick, setQuick] = useState<Quick>('all');

  const filter = useMemo<TeamReviewFilter>(
    () => ({
      ...(branchId ? { branch_id: branchId } : {}),
      ...(professionalId ? { professional_id: professionalId } : {}),
      ...(days ? { from: new Date(Date.now() - Number(days) * DAY_MS).toISOString() } : {}),
      ...(quick === 'unanswered' ? { unanswered: true } : {}),
      ...(quick === 'low' ? { rating_lte: LOW_RATING } : {}),
    }),
    [branchId, professionalId, days, quick],
  );
  const { page, failed, busy, retry, more, changed } = useTeamReviews(filter);
  const quickLabel: Record<Quick, string> = { all: t('review.team_all'), unanswered: t('review.team_unanswered', { count: page?.unanswered_count ?? 0 }), low: t('review.team_low') };

  return (
    <section className="kv-team-reviews" data-screen-code="P24">
      <div>
        <h1>{t('review.team_title')}</h1>
        <p className="kv-muted">{t('review.team_subtitle')}</p>
      </div>
      <div className="kv-row" data-testid="review-filters">
        <label className="kv-field">
          <span>{t('review.team_branch')}</span>
          <select className="kv-select" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value={ALL}>{t('review.team_all')}</option>
            {branches.map((b) => (
              <option key={b.branch_id} value={b.branch_id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label className="kv-field">
          <span>{t('review.team_professional')}</span>
          <select className="kv-select" value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
            <option value={ALL}>{t('review.team_all_professionals')}</option>
            {Object.entries(names).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="kv-field">
          <span>{t('review.team_period')}</span>
          <select className="kv-select" value={days} onChange={(e) => setDays(e.target.value)}>
            <option value={ALL}>{t('review.team_period_all')}</option>
            {PERIODS.map((p) => (
              <option key={p} value={p}>
                {t(`review.team_period_${p}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="kv-team-reviews-columns">
        <div>
          {page ? <Overview page={page} names={names} /> : <Skeleton shape="card" />}
          {business ? <PageVisibility businessId={business.business_id} /> : null}
        </div>
        <div>
          <div className="kv-chip-group" role="group" aria-label={t('review.team_quick_filters')}>
            {QUICK.map((q) => (
              <Chip key={q} label={quickLabel[q]} selected={quick === q} onClick={() => setQuick(q)} />
            ))}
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
              <TeamReviewCard
                key={r.review_id}
                review={r}
                caption={[r.professional_id ? names[r.professional_id] : undefined, itemNames[r.item_id]]}
                timeZone={branches.find((b) => b.branch_id === r.branch_id)?.timezone}
                onChanged={changed}
              />
            ))}
          </ul>
          {page?.next_cursor ? (
            <Button type="button" variant="secondary" loading={busy} disabled={busy} onClick={more}>
              {t('review.public_more')}
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/** Nota, distribuição e nota de cada profissional nos últimos 12 meses. */
function Overview({ page, names }: { readonly page: TeamReviewPage; readonly names: Names }) {
  const { average, count_12m, distribution } = page.summary;
  const people = page.professionals.filter((p) => names[p.professional_id]);
  return (
    <>
      <div className="kv-review-card" data-testid="team-summary">
        {average === null ? (
          <div>
            <strong>{t('review.public_few_title')}</strong>
            <p className="kv-muted">{t('review.public_few_body')}</p>
          </div>
        ) : (
          <div className="kv-review-card-head">
            <strong className="kv-review-number">{formatAverage(average)}</strong>
            <div>
              <Stars value={average} label={t('review.public_rating_label', { average: formatAverage(average), count: count_12m })} />
              <p>{t('review.team_count', { count: count_12m })}</p>
            </div>
          </div>
        )}
        <ul className="kv-plain kv-stack" aria-label={t('review.team_distribution')}>
          {distribution.map((d) => (
            <li key={d.rating} className="kv-rating-row">
              <span aria-hidden="true">{d.rating}</span>
              <ProgressBar size="block" value={d.count} max={count_12m || 1} label={t('review.team_distribution_row', { rating: d.rating, count: d.count })} />
            </li>
          ))}
        </ul>
      </div>
      {people.length > 0 ? (
        <div className="kv-review-card" data-testid="team-professionals">
          <h2>{t('review.team_by_professional')}</h2>
          <ul className="kv-plain kv-stack">
            {people.map((p) => (
              <li key={p.professional_id} className="kv-rating-person">
                <Avatar name={names[p.professional_id] as string} />
                <span>{names[p.professional_id]}</span>
                <span>{p.average === null ? t('review.team_count', { count: p.count_12m }) : t('review.team_professional_rating', { average: formatAverage(p.average), count: p.count_12m })}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

/** "Mostrar avaliações na página". Só o Proprietário recebe a configuração; para os outros o cartão não existe. */
function PageVisibility({ businessId }: { readonly businessId: string }) {
  const [settings, setSettings] = useState<ReviewSettings>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void getReviewSettings()
      .catch(() => undefined)
      .then((r) => setSettings(r?.status === 200 ? r.data.items.find((s) => s.business_id === businessId) : undefined));
  }, [businessId]);
  if (!settings) return null;

  async function change(show: boolean) {
    setBusy(true);
    setFailed(false);
    const r = await setReviewSettings({ business_id: businessId, show_reviews_on_page: show }).catch(() => undefined);
    setBusy(false);
    if (r?.status === 200) setSettings(r.data);
    else setFailed(true);
  }
  return (
    <div className="kv-review-card" data-testid="review-visibility">
      <div className="kv-split">
        <strong>{t('review.team_show')}</strong>
        <Switch label={t('review.team_show')} checked={settings.show_reviews_on_page} disabled={busy || settings.always_private} onCheckedChange={(on) => void change(on)} />
      </div>
      <p className="kv-muted">{t(settings.always_private ? 'review.team_always_private' : 'review.team_show_hint')}</p>
      {failed ? <Alert tone="error" title={t('review.team_show_failed')} /> : null}
    </div>
  );
}

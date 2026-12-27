import { useState } from 'react';
import { formatAverage, formatServiceMonth, t } from '@koovela/i18n';
import { listPublicReviews, type PublicReview, type PublicReviewPage, type RatingSummary } from '@koovela/sdk/reviews';
import { Alert, Button, Icon } from '@koovela/ui-web';

const STARS = [1, 2, 3, 4, 5] as const;

/** "★ 4,9 (86)" ao lado de um nome; sem nota, nada aparece. */
export function RatingInline({ rating }: { readonly rating: RatingSummary | undefined }) {
  if (!rating || rating.average === null) return null;
  const average = formatAverage(rating.average);
  return (
    <span className="kv-rating" role="img" aria-label={t('review.public_rating_label', { average, count: rating.count_12m })} data-testid="rating">
      <Icon name="star" /> {t('review.public_rating', { average, count: rating.count_12m })}
    </span>
  );
}

/** Nota no cabeçalho da página: "★ 4,9 (127 avaliações)" ou "Poucas avaliações". */
export function RatingHeader({ rating }: { readonly rating: RatingSummary }) {
  if (rating.average === null) return <p className="kv-muted">{t('review.public_few')}</p>;
  const average = formatAverage(rating.average);
  return (
    <p className="kv-rating" data-testid="page-rating">
      <Icon name="star" /> {t('review.public_rating', { average, count: t('review.public_rating_count', { count: rating.count_12m }) })}
    </p>
  );
}

function Stars({ value, label }: { readonly value: number; readonly label: string }) {
  return (
    <span className="kv-stars" role="img" aria-label={label}>
      {STARS.map((n) => (
        <span key={n} data-on={n <= Math.round(value)}>
          <Icon name="star" />
        </span>
      ))}
    </span>
  );
}

/** Resposta do estabelecimento, logo abaixo da avaliação (Figma 204:8623). */
export function ReviewReply({ body }: { readonly body: string }) {
  return (
    <div className="kv-review-reply" data-testid="review-reply">
      <strong>{t('review.public_reply')}</strong>
      <p className="kv-review-text">{body}</p>
    </div>
  );
}

export interface PublicReviewsProps {
  readonly slug: string;
  readonly branchId: string | undefined;
  readonly first: PublicReviewPage;
  /** Nomes do catálogo e da equipe, por id. O que não está mais na página fica sem nome. */
  readonly itemNames: Readonly<Record<string, string>>;
  readonly professionalNames: Readonly<Record<string, string>>;
}

/** W07 · Aba Avaliações (spec 016 US2; Figma 204:8623; sem nota, 204:6920). */
export function PublicReviews({ slug, branchId, first, itemNames, professionalNames }: PublicReviewsProps) {
  const [items, setItems] = useState<readonly PublicReview[]>(first.items);
  const [cursor, setCursor] = useState(first.next_cursor);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { average, count_12m } = first.summary;

  async function more() {
    if (!cursor) return;
    setBusy(true);
    setFailed(false);
    const r = await listPublicReviews(slug, { cursor, ...(branchId ? { branch_id: branchId } : {}) }).catch(() => undefined);
    setBusy(false);
    if (r?.status !== 200) return setFailed(true);
    setItems((shown) => [...shown, ...r.data.items]);
    setCursor(r.data.next_cursor);
  }

  return (
    <section className="kv-stack" data-testid="public-reviews" aria-labelledby="reviews-title">
      <h2 id="reviews-title" className="kv-visually-hidden">
        {t('review.public_tab_reviews')}
      </h2>
      {average === null ? (
        <div className="kv-review-card" data-testid="few-reviews">
          <strong>{t('review.public_few_title')}</strong>
          <p>{t('review.public_few_body')}</p>
        </div>
      ) : (
        <div className="kv-review-card kv-review-average" data-testid="reviews-average">
          <strong>{formatAverage(average)}</strong>
          <div>
            <Stars value={average} label={t('review.public_rating_label', { average: formatAverage(average), count: count_12m })} />
            <p>{t('review.public_basis', { count: count_12m })}</p>
          </div>
        </div>
      )}
      <ul className="kv-plain kv-stack">
        {items.map((r) => {
          const professional = r.professional_id ? professionalNames[r.professional_id] : undefined;
          const caption = [itemNames[r.item_id], professional && t('review.public_with', { name: professional }), formatServiceMonth(r.service_month), r.edited && t('review.public_edited')];
          return (
            <li key={r.review_id} className="kv-review-card" data-testid="public-review">
              <div className="kv-review-card-head">
                <div>
                  <strong>{r.author_display}</strong>
                  <p>{caption.filter(Boolean).join(' · ')}</p>
                </div>
                <Stars value={r.rating} label={t('review.public_item_rating', { count: r.rating })} />
              </div>
              <p className="kv-review-text">{r.comment}</p>
              {r.reply ? <ReviewReply body={r.reply.body} /> : null}
            </li>
          );
        })}
      </ul>
      {failed ? (
        <Alert tone="error" title={t('review.public_more_failed')} />
      ) : null}
      {cursor ? (
        <Button type="button" variant="secondary" loading={busy} disabled={busy} onClick={() => void more()}>
          {t('review.public_more')}
        </Button>
      ) : null}
    </section>
  );
}

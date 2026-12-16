import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { listSavedCards, removeSavedCard, type SavedCard } from '@koovela/sdk/payments';
import { Button } from '@koovela/ui-web';

export function meta() {
  return [{ title: `${t('payments.saved_cards_title')} · Koovela` }];
}

/**
 * W20-pagamentos · Meios de pagamento do consumidor (Spec 012, REQ-PAG-024, T032):
 * lista cartões salvos com bandeira, últimos 4 dígitos, aviso de vencimento, consentimentos
 * registrados e opção de remoção.
 */
export default function ConsumerSavedCardsWeb() {
  const [cards, setCards] = useState<SavedCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await listSavedCards();
      if (r.status === 200 && Array.isArray(r.data?.cards)) {
        setCards(r.data.cards);
      } else {
        setCards([]);
      }
    } catch {
      setCards([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleRemove(cardId: string) {
    setRemovingId(cardId);
    setNotice(null);
    try {
      const r = await removeSavedCard(cardId);
      if (r.status === 204) {
        setCards((prev) => prev.filter((c) => c.card_id !== cardId));
        setNotice(t('payments.saved_cards_removed'));
      }
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <section className="kv-stack" data-screen-code="W20-pagamentos">
      <div className="kv-panel kv-stack">
        <h1>{t('payments.saved_cards_title')}</h1>
        <p className="kv-muted">{t('payments.saved_cards_subtitle')}</p>

        {notice ? (
          <p role="status" aria-live="polite" data-testid="saved-cards-notice">
            {notice}
          </p>
        ) : null}

        {!loading && cards.length === 0 ? (
          <p className="kv-muted" data-testid="saved-cards-empty">
            {t('payments.saved_cards_empty')}
          </p>
        ) : (
          <ul className="kv-plain kv-stack" data-testid="saved-cards-list">
            {cards.map((card) => {
              const expMonth = String(card.exp_month).padStart(2, '0');
              return (
                <li key={card.card_id} className="kv-device" data-testid="saved-card-item">
                  <div className="kv-stack">
                    <strong>
                      {t('payments.card_saved_item', {
                        brand: card.brand,
                        last4: card.last4,
                        expMonth,
                        expYear: String(card.exp_year),
                      })}
                    </strong>
                    {card.is_expired ? (
                      <div className="kv-stack">
                        <span className="kv-danger" data-testid="saved-card-expired-badge">
                          {t('payments.card_expired_badge')}
                        </span>
                        <span className="kv-muted">{t('payments.card_expired_warning')}</span>
                      </div>
                    ) : null}
                    <div className="kv-row">
                      {card.consent_purchase_at ? (
                        <small className="kv-muted">{t('payments.saved_cards_consent_purchase')}</small>
                      ) : null}
                      {card.consent_fee_at ? (
                        <small className="kv-muted">{t('payments.saved_cards_consent_fee')}</small>
                      ) : null}
                      {card.consent_recurring_at ? (
                        <small className="kv-muted">{t('payments.saved_cards_consent_recurring')}</small>
                      ) : null}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={removingId === card.card_id}
                    onClick={() => void handleRemove(card.card_id)}
                    data-testid={`remove-card-${card.card_id}`}
                  >
                    {removingId === card.card_id ? t('payments.saved_cards_removing') : t('payments.saved_cards_remove_btn')}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

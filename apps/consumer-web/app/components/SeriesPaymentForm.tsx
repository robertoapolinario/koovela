import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import type { Series } from '@koovela/sdk/series';
import {
  authorizeCardForRecurring,
  loadSeriesCards,
  type SeriesCard,
  type SeriesPackage,
  type SeriesPaymentChoice,
} from '@koovela/sdk/series-payment';
import { Alert, Button, Icon } from '@koovela/ui-web';

const brl = (cents: unknown) => (Number(cents) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const ON_SITE = 'on_site';
const DEPOSIT = 'deposit_per_occurrence';

const packageDetail = (p: SeriesPackage) =>
  p.available === 1 ? t('series.payment_other_package_detail_one', { name: p.name }) : t('series.payment_other_package_detail', { name: p.name, n: p.available });

/**
 * W16 › Trocar a forma de pagamento (Spec 013, T048; REQ-SER-044; Figma 198:3698): outro pacote com sessões,
 * sinal em cada vez no cartão salvo (com autorização de cobrança recorrente via 012 T089 quando ainda não
 * houver cartão autorizado), ou no local.
 */
export function SeriesPaymentForm({
  series,
  packages,
  busy,
  onCancel,
  onSave,
}: {
  readonly series: Series;
  readonly packages: readonly SeriesPackage[];
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onSave: (choice: SeriesPaymentChoice) => void;
}) {
  const [cards, setCards] = useState<readonly SeriesCard[]>([]);
  const [selectedCardId, setSelectedCardId] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [choice, setChoice] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const others = packages.filter((p) => p.available > 0 && p.account_id !== series.rule?.package_account_id);
  const deposit = series.display?.deposit;
  const name = `series_payment_${series.series_id}`;
  const card = cards.find((c) => Boolean(c.consent_recurring_at)) ?? null;
  const unconsentedCards = card ? [] : cards.filter((c) => !c.consent_recurring_at && Boolean(c.card_id));

  useEffect(() => {
    let active = true;
    void loadSeriesCards().then((list) => {
      if (!active) return;
      setCards(list);
      const firstUnconsented = list.find((c) => !c.consent_recurring_at && c.card_id);
      if (firstUnconsented?.card_id) setSelectedCardId(firstUnconsented.card_id);
    });
    return () => {
      active = false;
    };
  }, []);

  async function authorizeCard() {
    const targetId = selectedCardId || unconsentedCards[0]?.card_id;
    if (!targetId) return;
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const r = await authorizeCardForRecurring(targetId);
      if (r.ok) {
        setCards((prev) =>
          prev.map((c) => (c.card_id === targetId ? { ...c, consent_recurring_at: r.consent_recurring_at } : c)),
        );
        setChoice(DEPOSIT);
        setAuthorized(true);
        setAuthNotice(t('series.payment_authorize_saved_card_ok'));
      } else {
        setAuthError(r.detail ?? t('series.payment_authorize_saved_card_error'));
      }
    } finally {
      setAuthBusy(false);
    }
  }

  function save() {
    if (choice === ON_SITE) onSave({ payment_mode: 'on_site' });
    else if (choice === DEPOSIT) onSave({ payment_mode: 'deposit_per_occurrence', authorize_auto_charge: authorized });
    else onSave({ payment_mode: 'package', package_account_id: choice });
  }

  return (
    <div className="kv-stack" data-testid="series-payment-form">
      {authNotice ? <Alert tone="success" title={authNotice} /> : null}
      {authError ? <Alert tone="error" title={authError} /> : null}
      <fieldset className="kv-options" aria-label={t('series.payment_choice')}>
        {others.map((p) => (
          <label key={p.account_id} className="kv-option">
            <Icon name="repeat" />
            <span>
              <strong>{t('series.payment_other_package')}</strong>
              <small>{packageDetail(p)}</small>
            </span>
            <input type="radio" name={name} checked={choice === p.account_id} onChange={() => setChoice(p.account_id)} />
          </label>
        ))}
        {card ? (
          <label className="kv-option">
            <Icon name="card" />
            <span>
              <strong>{t('series.payment_deposit')}</strong>
              <small>
                {deposit
                  ? t('series.payment_deposit_detail', { amount: brl(deposit.amount_cents), brand: card.brand, last4: card.last4 })
                  : t('series.payment_deposit_detail_no_amount', { brand: card.brand, last4: card.last4 })}
              </small>
            </span>
            <input type="radio" name={name} checked={choice === DEPOSIT} onChange={() => setChoice(DEPOSIT)} />
          </label>
        ) : null}
        <label className="kv-option">
          <Icon name="map-pin" />
          <span>
            <strong>{t('series.payment_on_site')}</strong>
            <small>{t('series.payment_on_site_detail')}</small>
          </span>
          <input type="radio" name={name} checked={choice === ON_SITE} onChange={() => setChoice(ON_SITE)} />
        </label>
      </fieldset>
      {unconsentedCards.length > 0 ? (
        <div className="kv-stack" data-testid="series-authorize-saved-card">
          <p className="kv-muted">{t('series.payment_authorize_saved_card_hint')}</p>
          {unconsentedCards.length > 1 ? (
            <label className="kv-field">
              <span>{t('series.payment_authorize_saved_card_select')}</span>
              <select className="kv-select" value={selectedCardId} onChange={(e) => setSelectedCardId(e.target.value)}>
                {unconsentedCards.map((c) => (
                  <option key={c.card_id} value={c.card_id}>
                    {t('series.payment_authorize_saved_card_option', { brand: c.brand, last4: c.last4 })}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>
              <strong>
                {t('series.payment_authorize_saved_card_option', {
                  brand: unconsentedCards[0]!.brand,
                  last4: unconsentedCards[0]!.last4,
                })}
              </strong>
            </p>
          )}
          <div className="kv-row">
            <Button
              type="button"
              variant="secondary"
              disabled={busy || authBusy}
              onClick={() => void authorizeCard()}
              data-testid="series-authorize-card-btn"
            >
              {authBusy ? t('series.payment_authorize_saved_card_busy') : t('series.payment_authorize_saved_card_btn')}
            </Button>
          </div>
        </div>
      ) : null}
      {choice === DEPOSIT ? (
        <label className="kv-check">
          <input type="checkbox" checked={authorized} onChange={(e) => setAuthorized(e.target.checked)} />
          <span>{t('series.payment_authorize_card')}</span>
        </label>
      ) : null}
      <div className="kv-row">
        <Button type="button" variant="secondary" disabled={busy || authBusy} onClick={onCancel}>
          {t('series.payment_not_now')}
        </Button>
        <Button type="button" variant="primary" disabled={busy || authBusy || !choice || (choice === DEPOSIT && !authorized)} onClick={save} data-testid="series-payment-save">
          {t('series.payment_save')}
        </Button>
      </div>
    </div>
  );
}

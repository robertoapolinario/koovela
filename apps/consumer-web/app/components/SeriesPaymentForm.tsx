import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import type { Series } from '@koovela/sdk/series';
import { loadSeriesCard, type SeriesCard, type SeriesPackage, type SeriesPaymentChoice } from '@koovela/sdk/series-payment';
import { Button, Icon } from '@koovela/ui-web';

const brl = (cents: unknown) => (Number(cents) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const ON_SITE = 'on_site';
const DEPOSIT = 'deposit_per_occurrence';

const packageDetail = (p: SeriesPackage) =>
  p.available === 1 ? t('series.payment_other_package_detail_one', { name: p.name }) : t('series.payment_other_package_detail', { name: p.name, n: p.available });

/**
 * W16 › Trocar a forma de pagamento (Spec 013, T048; REQ-SER-044; Figma 198:3698): outro pacote com sessões,
 * sinal em cada vez no cartão já autorizado para cobrança recorrente, ou no local.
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
  const [card, setCard] = useState<SeriesCard | null>(null);
  const [choice, setChoice] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const others = packages.filter((p) => p.available > 0 && p.account_id !== series.rule?.package_account_id);
  const deposit = series.display?.deposit;
  const name = `series_payment_${series.series_id}`;

  useEffect(() => {
    void loadSeriesCard().then(setCard);
  }, []);

  function save() {
    if (choice === ON_SITE) onSave({ payment_mode: 'on_site' });
    else if (choice === DEPOSIT) onSave({ payment_mode: 'deposit_per_occurrence', authorize_auto_charge: authorized });
    else onSave({ payment_mode: 'package', package_account_id: choice });
  }

  return (
    <div className="kv-stack" data-testid="series-payment-form">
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
      {choice === DEPOSIT ? (
        <label className="kv-check">
          <input type="checkbox" checked={authorized} onChange={(e) => setAuthorized(e.target.checked)} />
          <span>{t('series.payment_authorize_card')}</span>
        </label>
      ) : null}
      <div className="kv-row">
        <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>
          {t('series.payment_not_now')}
        </Button>
        <Button type="button" variant="primary" disabled={busy || !choice || (choice === DEPOSIT && !authorized)} onClick={save} data-testid="series-payment-save">
          {t('series.payment_save')}
        </Button>
      </div>
    </div>
  );
}

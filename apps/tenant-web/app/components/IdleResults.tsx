import { useEffect, useId, useState } from 'react';
import { t } from '@koovela/i18n';
import { idleResults, type IdleResults as Results } from '@koovela/sdk/waitlist';
import { Alert, Chip, Skeleton } from '@koovela/ui-web';
import { problemDetail } from '../business.ts';

const PERIODS = ['this_month', 'last_month', 'last_90', 'dates'] as const;
type Period = (typeof PERIODS)[number];
interface Range {
  readonly from: string;
  readonly to: string;
}

const iso = (d: Date) => new Intl.DateTimeFormat('en-CA').format(d);
/** Dias do calendário de quem olha; cada filial conta o dia no próprio fuso. */
function rangeOf(period: Exclude<Period, 'dates'>, now = new Date()): Range {
  const [year, month] = [now.getFullYear(), now.getMonth()];
  if (period === 'last_month') return { from: iso(new Date(year, month - 1, 1)), to: iso(new Date(year, month, 0)) };
  return { from: iso(period === 'this_month' ? new Date(year, month, 1) : new Date(year, month, now.getDate() - 89)), to: iso(now) };
}

const count = (value: number) => new Intl.NumberFormat('pt-BR').format(value);
// eslint-disable-next-line koovela/no-number-money -- só para exibir o valor que já veio em centavos da API
const brl = (cents: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);

/** "Resultado" da P08 (spec 014, T041; REQ-FIL-052, SC-007; Figma 220:14975): o que as ofertas renderam no período. */
export function IdleResults({ businessId }: { readonly businessId: string }) {
  const id = useId();
  const [period, setPeriod] = useState<Period>('this_month');
  const [dates, setDates] = useState<Range>({ from: '', to: '' });
  const [results, setResults] = useState<Results | null>(null);
  const [error, setError] = useState<string>();

  const { from, to } = period === 'dates' ? dates : rangeOf(period);
  const inverted = from !== '' && to !== '' && from > to;
  const ready = from !== '' && to !== '' && !inverted;
  useEffect(() => {
    setResults(null);
    setError(undefined);
    if (!ready) return;
    let current = true;
    void idleResults({ business_id: businessId, from, to })
      .catch(() => undefined)
      .then((r) => {
        if (!current) return;
        if (r?.status === 200) setResults(r.data);
        else setError(problemDetail(r?.data, t('idle_rule.results_failed')));
      });
    return () => {
      current = false;
    };
  }, [businessId, from, to, ready]);

  const cards = results
    ? [
        [t('idle_rule.sent'), count(results.sent)],
        [t('idle_rule.accepted'), count(results.accepted)],
        [t('idle_rule.completed'), count(results.completed)],
        [t('idle_rule.revenue'), brl(results.revenue_cents)],
        [t('idle_rule.discounts'), brl(results.discount_cents)],
        [t('idle_rule.koovela_fee'), results.fee_cents === null ? t('idle_rule.fee_unavailable') : brl(results.fee_cents)],
      ]
    : [];
  const dateFields = [
    ['from', t('idle_rule.date_from')],
    ['to', t('idle_rule.date_to')],
  ] as const;

  return (
    <section className="kv-idle-results" aria-labelledby={`${id}-title`} data-testid="p08-results">
      <div className="kv-idle-period">
        <h2 id={`${id}-title`}>{t('idle_rule.results')}</h2>
        <div className="kv-chip-group" role="group" aria-labelledby={`${id}-title`}>
          {PERIODS.map((p) => (
            <Chip key={p} label={t(`idle_rule.period_${p}`)} selected={p === period} onClick={() => setPeriod(p)} />
          ))}
        </div>
      </div>
      {period === 'dates' ? (
        <div className="kv-idle-window">
          {dateFields.map(([key, label]) => (
            <label key={key} className="kv-field">
              <span>{label}</span>
              <input type="date" value={dates[key]} onChange={(e) => setDates({ ...dates, [key]: e.target.value })} />
            </label>
          ))}
        </div>
      ) : null}
      {inverted ? <Alert tone="error" title={t('idle_rule.dates_order')} /> : null}
      {error ? <Alert tone="error" title={error} /> : null}
      {ready && !results && !error ? <Skeleton shape="card" /> : null}
      {results ? (
        <>
          <dl className="kv-idle-cards">
            {cards.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <small>{t('idle_rule.results_note')}</small>
        </>
      ) : null}
    </section>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button } from '@koovela/ui-web';
import { getMyCommissions, type CommissionLedgerResponse } from '@koovela/sdk/workforce';

/** KD3 · Minhas comissões (spec 007 US5, portal do colaborador /pro/commissions). */
export const meta = () => [{ title: `${t('workforce.pro_commissions_title')} · Koovela` }];

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

export default function ProCommissionsPage() {
  const [period, setPeriod] = useState<'week' | 'month'>('month');
  const [ledger, setLedger] = useState<CommissionLedgerResponse>();

  const load = useCallback(async (p: 'week' | 'month') => {
    const r = await getMyCommissions({ period: p }).catch(() => undefined);
    if (r?.status === 200) setLedger(r.data);
  }, []);

  useEffect(() => {
    void load(period);
  }, [period, load]);

  return (
    <section className="kv-stack" data-screen-code="KD3">
      <h1>{t('workforce.pro_commissions_title')}</h1>
      <div className="kv-row">
        <Button type="button" variant={period === 'week' ? 'primary' : 'secondary'} onClick={() => setPeriod('week')}>
          {t('workforce.period_week')}
        </Button>
        <Button type="button" variant={period === 'month' ? 'primary' : 'secondary'} onClick={() => setPeriod('month')}>
          {t('workforce.period_month')}
        </Button>
      </div>
      {ledger ? (
        <>
          <div className="kv-row">
            <div className="kv-panel">
              <p className="kv-muted">{t('workforce.total_estimated')}</p>
              <strong data-testid="total-estimated">{brl(ledger.total_estimated.amount_cents)}</strong>
            </div>
            <div className="kv-panel">
              <p className="kv-muted">{t('workforce.total_confirmed')}</p>
              <strong data-testid="total-confirmed">{brl(ledger.total_confirmed.amount_cents)}</strong>
            </div>
          </div>
          {ledger.entries.length === 0 ? (
            <p className="kv-muted">{t('workforce.no_entries')}</p>
          ) : (
            <ul className="kv-plain kv-stack">
              {ledger.entries.map((entry) => (
                <li key={entry.entry_id} className="kv-device" data-testid="commission-entry">
                  <div>
                    <strong>{brl(entry.amount.amount_cents)}</strong>
                    <p className="kv-muted">
                      {entry.kind} · {entry.status} · {entry.created_at}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="kv-muted">{t('business.loading')}</p>
      )}
    </section>
  );
}

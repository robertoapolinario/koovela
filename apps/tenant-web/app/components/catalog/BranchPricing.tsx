import { useState } from 'react';
import { t } from '@koovela/i18n';
import { Button } from '@koovela/ui-web';
import { setBranchAvailability, type BranchAvailabilityView } from '@koovela/sdk/catalog';
import { problemDetail, type BranchSummary } from '../../business.ts';

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

export function BranchPricing({
  serviceId,
  items,
  branches,
  onSaved,
}: {
  readonly serviceId: string;
  readonly items: readonly BranchAvailabilityView[];
  readonly branches: readonly BranchSummary[];
  readonly onSaved: () => Promise<void>;
}) {
  const [prices, setPrices] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((x) => [x.branch_id, x.branch_price ? (Number(x.branch_price.amount_cents) / 100).toFixed(2) : ''])),
  );
  const [busyId, setBusyId] = useState<string>();
  const [error, setError] = useState<string>();

  async function save(branchId: string, body: { available?: boolean; price?: { amount_cents: ReturnType<typeof Number>; currency: 'BRL' } | null }) {
    setBusyId(branchId);
    setError(undefined);
    try {
      const r = await setBranchAvailability(serviceId, branchId, body as never);
      if (r.status !== 200) return setError(problemDetail(r.data, t('business.error')));
      await onSaved();
    } finally {
      setBusyId(undefined);
    }
  }

  return (
    <div className="kv-stack" data-testid="branch-pricing">
      <h3>{t('catalog.branch_pricing')}</h3>
      {error ? <p role="alert">{error}</p> : null}
      <ul className="kv-plain kv-stack">
        {items.map((item) => {
          const brName = branches.find((b) => b.branch_id === item.branch_id)?.name ?? item.branch_id;
          const val = prices[item.branch_id] ?? '';
          return (
            <li key={item.branch_id} className="kv-panel kv-branch" data-testid={`branch-price-${item.branch_id}`}>
              <label className="kv-check">
                <input
                  type="checkbox"
                  checked={item.available}
                  disabled={busyId === item.branch_id}
                  onChange={(e) => void save(item.branch_id, { available: e.target.checked })}
                />
                <span>{brName}</span>
              </label>
              <span className="kv-muted">{brl(item.effective_price.amount_cents)}</span>
              <input
                aria-label={`${t('catalog.branch_custom_price')} · ${brName}`}
                className="kv-select"
                inputMode="decimal"
                placeholder="0,00"
                value={val}
                onChange={(e) => setPrices({ ...prices, [item.branch_id]: e.target.value })}
              />
              <Button
                type="button"
                variant="secondary"
                disabled={busyId === item.branch_id || !val.trim()}
                onClick={() => {
                  const cents = BigInt(Math.round(Number(val.replace(',', '.')) * 100));
                  void save(item.branch_id, { price: { amount_cents: Number(cents), currency: 'BRL' } });
                }}
              >
                {t('catalog.save')}
              </Button>
              {item.branch_price ? (
                <button
                  type="button"
                  className="kv-link-button"
                  disabled={busyId === item.branch_id}
                  onClick={() => {
                    setPrices({ ...prices, [item.branch_id]: '' });
                    void save(item.branch_id, { price: null });
                  }}
                >
                  {t('catalog.branch_use_default')}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

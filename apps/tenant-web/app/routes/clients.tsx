import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { exportConsumerBase, listConsumerBase, type ConsumerBaseItem } from '@koovela/sdk/care-notes';
import { Alert, Button, EmptyState, Skeleton } from '@koovela/ui-web';
import { useCurrentBusiness } from '../business.ts';

export const meta = () => [{ title: `${t('records.base_title')} · Koovela` }];

/**
 * P11 · Clientes / Base de consumidores (spec 020 US6, T038; Figma 12:1535).
 * Busca por nome (prefixo) ou celular completo; nunca por texto de anotação.
 * Exportação restrita ao Proprietário com reautenticação recente, sem anotações nem alertas.
 */
export default function ClientsRoute() {
  const { business } = useCurrentBusiness();
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<readonly ConsumerBaseItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (qText?: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listConsumerBase({
          ...(business ? { business_id: business.business_id } : {}),
          ...(qText?.trim() ? { q: qText.trim() } : {}),
        });
        if (res.status === 200) setItems(res.data.items);
        else setError(t('care_notes.consumer_error'));
      } finally {
        setLoading(false);
      }
    },
    [business],
  );

  useEffect(() => {
    void load();
  }, [load]);

  async function doExport() {
    setExporting(true);
    setError(null);
    try {
      const res = await exportConsumerBase({
        ...(business ? { business_id: business.business_id } : {}),
      });
      if (res.status !== 200) {
        setError(t('records.export_error'));
      }
    } finally {
      setExporting(false);
    }
  }

  return (
    <section data-screen-code="P11" className="kv-stack">
      <div className="kv-row">
        <h1>{t('records.base_title')}</h1>
        <Button type="button" variant="secondary" disabled={exporting} onClick={() => void doExport()} data-testid="p11-export-btn">
          {t('records.export_btn')}
        </Button>
      </div>
      <p className="kv-muted">{t('records.export_hint')}</p>
      <div className="kv-row">
        <label className="kv-field">
          <span>{t('records.search_label')}</span>
          <input
            className="kv-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('records.search_placeholder')}
            data-testid="p11-search-input"
          />
        </label>
        <Button type="button" variant="primary" onClick={() => void load(query)} data-testid="p11-search-btn">
          {t('records.search_btn')}
        </Button>
      </div>
      {error ? <Alert tone="error" title={error} /> : null}
      {loading ? (
        <Skeleton shape="card" />
      ) : items.length === 0 ? (
        <EmptyState title={t('records.empty_base')}>{t('records.export_hint')}</EmptyState>
      ) : (
        <div className="kv-stack" data-testid="p11-list">
          {items.map((item) => (
            <div key={item.consumer_id} className="kv-panel kv-row">
              <div className="kv-stack">
                <strong>{item.display_name ?? item.consumer_id}</strong>
                <span className="kv-muted">{item.phone_masked ?? '—'}</span>
                <span className="kv-muted">{t('records.visits_12m', { count: item.visits_12m })}</span>
              </div>
              <Link to={`/clients/${item.consumer_id}`} className="kv-auth-link">
                {t('records.open_record')}
              </Link>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

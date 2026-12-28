import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { exportConsumerBase, listConsumerBase, type ConsumerBaseListResponse, type ListConsumerBaseParams } from '@koovela/sdk/care-notes';
import { Alert, Button, Chip, EmptyScreen, EmptyState, Skeleton } from '@koovela/ui-web';
import { problemDetail, useCurrentBusiness } from '../business.ts';
import { formatCents, formatDay } from '../components/records/format.ts';
import { needsStepUp, StepUp } from '../components/StepUp.tsx';

export const meta = () => [{ title: `${t('records.base_title')} · Koovela` }];

const FILTERS = ['all', 'new', 'missing', 'no_shows'] as const;
type Filter = (typeof FILTERS)[number];
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const FILTER_PARAMS: Record<Filter, () => ListConsumerBaseParams> = {
  all: () => ({}),
  new: () => ({ first_seen_after: daysAgo(30) }),
  missing: () => ({ last_visit_before: daysAgo(60) }),
  no_shows: () => ({ min_no_shows_12m: 1 }),
};

/**
 * P11 · Base de clientes (spec 020 US6, REQ-ANO-050 a 052; Figma 12:1535).
 * A busca nunca olha o texto das anotações, e a exportação é só do Proprietário, com segundo fator recente.
 */
export default function ClientsRoute() {
  return useFlag('engagement.care_notes') ? <ClientBase /> : <EmptyScreen code="P11" title={t('nav.tenant.clients')} />;
}

function ClientBase() {
  const { business } = useCurrentBusiness();
  const businessId = business?.business_id;
  const [filter, setFilter] = useState<Filter>('all');
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<ConsumerBaseListResponse>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [exporting, setExporting] = useState(false);
  const [askCode, setAskCode] = useState(false);
  const latest = useRef(0);

  const load = useCallback(
    async (cursor?: string) => {
      if (!businessId) return;
      const turn = ++latest.current;
      setBusy(true);
      setError(undefined);
      const r = await listConsumerBase({ business_id: businessId, ...FILTER_PARAMS[filter](), ...(query ? { q: query } : {}), ...(cursor ? { cursor } : {}) }).catch(() => undefined);
      // Só a última consulta vale: trocar de filtro não pode misturar listas.
      if (turn !== latest.current) return;
      setBusy(false);
      if (r?.status !== 200) return setError(problemDetail(r?.data, t('records.load_error')));
      setPage((prev) => (cursor && prev ? { ...r.data, items: [...prev.items, ...r.data.items] } : r.data));
    },
    [businessId, filter, query],
  );
  useEffect(() => {
    setPage(undefined);
    void load();
  }, [load]);

  async function download() {
    if (!businessId) return;
    setExporting(true);
    setError(undefined);
    const r = await exportConsumerBase({ business_id: businessId }).catch(() => undefined);
    setExporting(false);
    setAskCode(r !== undefined && needsStepUp(r));
    if (r === undefined || r.status !== 200) {
      if (!r || !needsStepUp(r)) setError(problemDetail(r?.data, t('records.export_error')));
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([r.data.csv], { type: 'text/csv;charset=utf-8' }));
    a.download = r.data.filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function search(event: FormEvent) {
    event.preventDefault();
    setQuery(typed.trim());
  }

  const word = page?.health ? 'patient' : 'client';
  return (
    <section data-screen-code="P11" className="kv-stack">
      <div className="kv-split">
        <div>
          <h1>{t(`records.base_title_${word}`)}</h1>
          {page ? <p className="kv-muted">{t(`records.total_${word}`, { count: page.total })}</p> : null}
        </div>
        <Button type="button" variant="secondary" loading={exporting} disabled={exporting || !businessId} onClick={() => void download()} data-testid="p11-export-btn">
          {t('records.export_btn')}
        </Button>
      </div>
      {askCode ? <StepUp onConfirmed={download} /> : null}
      <form className="kv-row" role="search" onSubmit={search}>
        <div className="kv-field">
          <input type="search" maxLength={120} value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t('records.search_label')} placeholder={t('records.search_label')} />
        </div>
        <Button type="submit" variant="secondary">
          {t('records.search_btn')}
        </Button>
      </form>
      <div className="kv-chip-group" role="group" aria-label={t('records.filters_label')}>
        {FILTERS.map((f) => (
          <Chip key={f} label={t(`records.filter_${f}`)} selected={filter === f} onClick={() => setFilter(f)} />
        ))}
      </div>
      {error ? <Alert tone="error" title={error} /> : null}
      {!page && !error && business !== null ? <Skeleton shape="card" /> : null}
      {page?.items.length === 0 ? <EmptyState title={t('records.empty_base')} /> : null}
      {page && page.items.length > 0 ? (
        <div className="kv-table-wrap" aria-busy={busy}>
          <table className="kv-table" aria-label={t(`records.base_title_${word}`)}>
            <thead>
              <tr>
                <th scope="col">{t(`records.col_${word}`)}</th>
                <th scope="col">{t('records.col_last_visit')}</th>
                <th scope="col" className="kv-num">{t('records.col_visits')}</th>
                <th scope="col" className="kv-num">{t('records.col_spend')}</th>
                <th scope="col" className="kv-num">{t('records.col_no_shows')}</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((c) => (
                <tr key={c.consumer_id}>
                  <td>
                    <span className="kv-cell-text">
                      <Link to={`/clients/${c.consumer_id}`}>{c.preferred_name ?? c.display_name ?? t('records.no_name')}</Link>
                      <small>{[c.phone_masked, ...c.tags].filter(Boolean).join(' · ')}</small>
                    </span>
                  </td>
                  <td>{formatDay(c.last_visit_at)}</td>
                  <td className="kv-num">{c.visits_12m}</td>
                  <td className="kv-num">{formatCents(c.spend_12m_cents)}</td>
                  <td className="kv-num">{c.no_shows_12m}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {page?.next_cursor ? (
        <Button type="button" variant="secondary" loading={busy} disabled={busy} onClick={() => void load(page.next_cursor ?? undefined)}>
          {t('records.load_more')}
        </Button>
      ) : null}
    </section>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Chip, Field } from '@koovela/ui-web';
import { downloadAuditExport, exportAudit, listAuditQueries, searchAudit, type AuditItem, type AuditQuery, type SearchAuditParams } from '@koovela/sdk/backoffice';

/**
 * G10 · Trilha de auditoria (Figma 18:1472; spec 004, T048; REQ-AUD-021..026): pesquisa por período,
 * categoria e filtros, paginada por `seq`, com "atualizado até" (a trilha central fica alguns segundos
 * atrás). Recorte por perfil e IP truncado vêm do servidor. Exportar pede justificativa; consultas acima
 * de 90 dias e exportações aparecem na lista de consultas, com aviso quando ficam prontas.
 */
export const meta = () => [{ title: `${t('admin.audit.title')} · Koovela` }];

type Chip = { readonly key: string; readonly filter: Partial<SearchAuditParams> };
const CHIPS: readonly Chip[] = [
  { key: 'all', filter: {} },
  { key: 'support', filter: { category: 'support' } },
  { key: 'financial', filter: { category: 'financial' } },
  { key: 'sensitive', filter: { action: 'care_note.read' } },
  { key: 'flags', filter: { action: 'feature_flag.change' } },
  { key: 'management', filter: { category: 'management' } },
];
const day = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const when = (iso: string) => new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));
const clock = (iso: string) => new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));
type Problem = { detail?: string };

function save(name: string, type: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export default function Audit() {
  const [chip, setChip] = useState('all');
  const [from, setFrom] = useState(() => isoDay(new Date(Date.now() - 7 * day)));
  const [to, setTo] = useState(() => isoDay(new Date()));
  const [items, setItems] = useState<AuditItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [until, setUntil] = useState<string | null>(null);
  const [queries, setQueries] = useState<AuditQuery[]>([]);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [exporting, setExporting] = useState(false);
  const [justification, setJustification] = useState('');

  const params = useCallback((): SearchAuditParams => ({ from: `${from}T00:00:00Z`, to: new Date(new Date(`${to}T00:00:00Z`).getTime() + day).toISOString(), ...(CHIPS.find((c) => c.key === chip)?.filter ?? {}) }), [chip, from, to]);

  const loadQueries = useCallback(async () => {
    const r = await listAuditQueries();
    if (r.status === 200) setQueries(r.data.items);
  }, []);

  const search = useCallback(
    async (next?: string) => {
      setError(undefined);
      const r = await searchAudit({ ...params(), ...(next ? { cursor: next } : {}) });
      if (r.status === 200) {
        setItems((prev) => (next ? [...prev, ...r.data.items] : r.data.items));
        setCursor(r.data.next_cursor);
        setUntil(r.data.ingested_until);
      } else if (r.status === 202) {
        setItems([]);
        setCursor(null);
        setNotice(t('admin.audit.async_created'));
        await loadQueries();
      } else setError((r.data as Problem | undefined)?.detail ?? t('admin.audit.error'));
    },
    [params, loadQueries],
  );

  useEffect(() => {
    void search();
  }, [search]);
  useEffect(() => {
    void loadQueries();
    const id = setInterval(() => void loadQueries(), 15_000);
    return () => clearInterval(id);
  }, [loadQueries]);

  async function requestExport(e: React.FormEvent) {
    e.preventDefault();
    const p = params();
    const { from: f, to: tt, ...filters } = p;
    const r = await exportAudit({ from: f, to: tt, ...(Object.keys(filters).length ? { filters } : {}), justification: justification.trim() });
    if (r.status !== 202) return setError((r.data as Problem | undefined)?.detail ?? t('admin.audit.error'));
    setExporting(false);
    setJustification('');
    setNotice(t('admin.audit.export_requested'));
    await loadQueries();
  }

  async function download(id: string) {
    const r = await downloadAuditExport(id);
    if (r.status !== 200) return setError((r.data as Problem | undefined)?.detail ?? t('admin.audit.error'));
    save(`trilha-${id}.csv`, 'text/csv', r.data.csv);
    save(`trilha-${id}-prova.json`, 'application/json', JSON.stringify(r.data.proof, null, 2));
  }

  return (
    <section className="kv-audit" data-screen-code="G10">
      <div className="kv-team-head">
        <div>
          <h1>{t('admin.audit.title')}</h1>
          <p className="kv-muted">{t('admin.audit.subtitle')}</p>
        </div>
        <Button type="button" onClick={() => setExporting(true)}>
          {t('admin.audit.export')}
        </Button>
      </div>
      <div className="kv-audit-filters">
        <div className="kv-chips" role="group" aria-label={t('admin.audit.filters')}>
          {CHIPS.map((c) => (
            <Chip key={c.key} selected={chip === c.key} onClick={() => setChip(c.key)} label={t(`admin.audit.chip_${c.key}`)} />
          ))}
        </div>
        <Field label={t('admin.audit.from')} name="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Field label={t('admin.audit.to')} name="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      {exporting ? (
        <form className="kv-panel kv-stack" onSubmit={requestExport} aria-label={t('admin.audit.export')}>
          <label className="kv-field">
            <span>{t('admin.audit.justification')}</span>
            <textarea className="kv-textarea" rows={3} value={justification} onChange={(e) => setJustification(e.target.value)} minLength={10} maxLength={500} />
          </label>
          <p className="kv-muted">{t('admin.audit.justification_hint')}</p>
          <div className="kv-row">
            <Button type="submit" disabled={justification.trim().length < 10}>
              {t('admin.audit.export_confirm')}
            </Button>
            <button type="button" className="kv-link-button" onClick={() => setExporting(false)}>
              {t('admin.audit.cancel')}
            </button>
          </div>
        </form>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {until ? <p className="kv-muted" data-testid="ingested-until">{t('admin.audit.updated_until', { time: clock(until) })}</p> : null}
      <table className="kv-table">
        <thead>
          <tr>
            <th scope="col">{t('admin.audit.col_when')}</th>
            <th scope="col">{t('admin.audit.col_actor')}</th>
            <th scope="col">{t('admin.audit.col_action')}</th>
            <th scope="col">{t('admin.audit.col_target')}</th>
            <th scope="col">{t('admin.audit.col_justification')}</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <tr>
              <td colSpan={5}>{t('admin.audit.empty')}</td>
            </tr>
          ) : (
            items.map((i) => (
              <tr key={i.seq} data-testid="audit-row">
                <td>
                  <strong>{when(i.occurred_at)}</strong>
                </td>
                <td>
                  <span className="kv-cell-text">
                    <span>{i.actor_display_name ?? i.actor_id.slice(0, 8)}</span>
                    <small>
                      {t(`admin.audit.profiles.${i.actor_profile}`, { defaultValue: i.actor_profile })}
                      {i.ip ? ` · ${i.ip}` : ''}
                    </small>
                  </span>
                </td>
                <td>
                  <code className="kv-action" data-category={i.category} data-result={i.result}>
                    {i.action}
                  </code>
                  {i.result === 'denied' ? <small className="kv-block">{t('admin.audit.denied')}</small> : null}
                </td>
                <td>{[i.target_type, i.target_id?.slice(0, 8), i.tenant_id ? `${t('admin.audit.tenant')} ${i.tenant_id.slice(0, 8)}` : null].filter(Boolean).join(' · ') || '—'}</td>
                <td>{i.justification ?? '—'}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      {cursor ? (
        <Button type="button" onClick={() => void search(cursor)}>
          {t('admin.audit.more')}
        </Button>
      ) : null}
      {queries.length ? (
        <div className="kv-panel kv-stack" aria-label={t('admin.audit.queries')} role="region">
          <h2>{t('admin.audit.queries')}</h2>
          <ul className="kv-plain kv-stack">
            {queries.map((q) => (
              <li key={q.query_id} className="kv-device" data-testid="audit-query">
                <span className="kv-cell-text">
                  <strong>{t(`admin.audit.kind_${q.kind}`)}</strong>
                  <small>
                    {when(q.created_at)} · {t(`admin.audit.status_${q.status}`)}
                    {q.record_count !== null && q.record_count !== undefined ? ` · ${t('admin.audit.records', { count: q.record_count })}` : ''}
                  </small>
                </span>
                {q.kind === 'export' && q.status === 'ready' ? (
                  <button type="button" className="kv-link-button" onClick={() => void download(q.query_id)}>
                    {t('admin.audit.download')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

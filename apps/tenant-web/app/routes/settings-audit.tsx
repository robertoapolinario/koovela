import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { searchTenantAudit, type AuditItem, type SearchTenantAuditParams } from '@koovela/sdk/backoffice';

/**
 * Configurações › Trilha de auditoria do próprio tenant (spec 004, T049; REQ-AUD-027; clarify
 * 2026-11-25): ações da equipe e das sessões de suporte da Koovela, com filtros por pessoa, ação,
 * filial e período. O tenant é sempre o da credencial. Sem frame no protótipo: registrada em
 * docs/design/telas-sem-prototipo-004.md (código provisório P26-audit).
 */
export const meta = () => [{ title: `${t('staff.audit.title')} · Koovela` }];

const day = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const when = (iso: string) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function TenantAudit() {
  const [query] = useSearchParams();
  const [from, setFrom] = useState(() => isoDay(new Date(Date.now() - 30 * day)));
  const [to, setTo] = useState(() => isoDay(new Date()));
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [branch, setBranch] = useState('');
  const [supportOnly, setSupportOnly] = useState(query.get('suporte') === '1');
  const [items, setItems] = useState<AuditItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string>();

  const params = useCallback(
    (): SearchTenantAuditParams => ({
      from: `${from}T00:00:00Z`,
      to: new Date(new Date(`${to}T00:00:00Z`).getTime() + day).toISOString(),
      ...(UUID.test(actor.trim()) ? { actor_id: actor.trim() } : {}),
      ...(action.trim() ? { action: action.trim() } : {}),
      ...(UUID.test(branch.trim()) ? { branch_id: branch.trim() } : {}),
      ...(supportOnly ? { support_only: true } : {}),
    }),
    [from, to, actor, action, branch, supportOnly],
  );

  const load = useCallback(
    async (next?: string) => {
      setError(undefined);
      const r = await searchTenantAudit({ ...params(), ...(next ? { cursor: next } : {}) });
      if (r.status !== 200) return setError(t('staff.audit.error'));
      setItems((prev) => (next ? [...prev, ...r.data.items] : r.data.items));
      setCursor(r.data.next_cursor);
    },
    [params],
  );
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="kv-audit" data-screen-code="P26-audit">
      <div>
        <h1>{t('staff.audit.title')}</h1>
        <p className="kv-muted">{t('staff.audit.subtitle')}</p>
      </div>
      <form className="kv-audit-filters" onSubmit={(e) => (e.preventDefault(), void load())} aria-label={t('staff.audit.filters')}>
        <Field label={t('staff.audit.from')} name="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Field label={t('staff.audit.to')} name="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <Field label={t('staff.audit.person')} name="actor" value={actor} onChange={(e) => setActor(e.target.value)} />
        <Field label={t('staff.audit.action')} name="action" value={action} onChange={(e) => setAction(e.target.value)} />
        <Field label={t('staff.audit.branch')} name="branch" value={branch} onChange={(e) => setBranch(e.target.value)} />
        <label className="kv-check">
          <input type="checkbox" checked={supportOnly} onChange={(e) => setSupportOnly(e.target.checked)} />
          <span>{t('staff.audit.support_only')}</span>
        </label>
        <Button type="submit">{t('staff.audit.apply')}</Button>
      </form>
      {error ? <p role="alert">{error}</p> : null}
      <table className="kv-table">
        <thead>
          <tr>
            <th scope="col">{t('staff.audit.col_when')}</th>
            <th scope="col">{t('staff.audit.col_who')}</th>
            <th scope="col">{t('staff.audit.col_action')}</th>
            <th scope="col">{t('staff.audit.col_target')}</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <tr>
              <td colSpan={4}>{t('staff.audit.empty')}</td>
            </tr>
          ) : (
            items.map((i) => (
              <tr key={i.seq} data-testid="tenant-audit-row">
                <td>{when(i.occurred_at)}</td>
                <td>
                  <span className="kv-cell-text">
                    <span>{i.actor_display_name ?? i.actor_id.slice(0, 8)}</span>
                    <small>{i.support_session_id ? t('staff.audit.koovela_support') : t(`admin.audit.profiles.${i.actor_profile}`, { defaultValue: i.actor_profile })}</small>
                  </span>
                </td>
                <td>
                  <code className="kv-action" data-category={i.category} data-result={i.result}>
                    {i.action}
                  </code>
                  {i.result === 'denied' ? <small className="kv-block">{t('admin.audit.denied')}</small> : null}
                </td>
                <td>{[i.target_type, i.target_id?.slice(0, 8)].filter(Boolean).join(' · ') || '—'}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      {cursor ? (
        <Button type="button" onClick={() => void load(cursor)}>
          {t('staff.audit.more')}
        </Button>
      ) : null}
    </section>
  );
}

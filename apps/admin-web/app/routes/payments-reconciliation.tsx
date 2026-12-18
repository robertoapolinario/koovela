import { useState, type FormEvent } from 'react';
import { t } from '@koovela/i18n';
import {
  closeReconciliationIssue,
  listReconciliationIssues,
  type ReconciliationIssue,
} from '@koovela/sdk/payments';
import { Alert, Button, EmptyState, Field, Skeleton } from '@koovela/ui-web';

/**
 * G28 · Conciliação: fila de divergências (spec 012 US7, T052; REQ-PAG-072, SC-005). Tela nova, sem quadro
 * no protótipo (Figma uHnkbY8CjhyvGU31WrpKN0): segue o padrão de lista da G08. Só o Financeiro/Ops abre e
 * encerra; encerrar pede justificativa de pelo menos 10 caracteres e fica na trilha de auditoria.
 */
export const meta = () => [{ title: `${t('admin.reconciliation.title')} · Koovela` }];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Centavos (inteiro do contrato) em reais, sem passar por ponto flutuante. */
function money(value: number | bigint | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const v = BigInt(value);
  const abs = v < 0n ? -v : v;
  const reais = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${v < 0n ? '-' : ''}R$\u00a0${reais},${(abs % 100n).toString().padStart(2, '0')}`;
}
const when = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});
const problem = (data: unknown, fallback: string) =>
  (data as { detail?: string } | undefined)?.detail ?? fallback;

function CloseForm({
  tenantId,
  issue,
  onClosed,
}: {
  tenantId: string;
  issue: ReconciliationIssue;
  onClosed: () => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    const r = await closeReconciliationIssue(
      issue.issue_id,
      { tenant_id: tenantId },
      { justification: text.trim() },
    ).catch(() => undefined);
    setBusy(false);
    if (r?.status === 200) onClosed();
    else setError(problem(r?.data, t('admin.reconciliation.error')));
  }
  return (
    <form className="kv-stack" onSubmit={submit}>
      <Field
        label={t('admin.reconciliation.justification')}
        value={text}
        minLength={10}
        maxLength={2000}
        required
        onChange={(e) => setText(e.target.value)}
      />
      {error ? <Alert tone="error" title={error} /> : null}
      <Button type="submit" disabled={busy || text.trim().length < 10}>
        {t('admin.reconciliation.close')}
      </Button>
    </form>
  );
}

export default function PaymentsReconciliation() {
  const [tenantId, setTenantId] = useState('');
  const [state, setState] = useState<'open' | 'closed'>('open');
  const [items, setItems] = useState<readonly ReconciliationIssue[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  async function load(next = state) {
    if (!UUID_RE.test(tenantId.trim())) return setError(t('admin.reconciliation.invalid_tenant'));
    setLoading(true);
    setError(undefined);
    const r = await listReconciliationIssues({ tenant_id: tenantId.trim(), state: next }).catch(
      () => undefined,
    );
    setLoading(false);
    if (r?.status === 200) setItems(r.data.items);
    else setError(problem(r?.data, t('admin.reconciliation.error')));
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setNotice(undefined);
    void load();
  }

  return (
    <section className="kv-stack kv-finance" data-screen-code="G28">
      <div>
        <h1>{t('admin.reconciliation.title')}</h1>
        <p className="kv-muted">{t('admin.reconciliation.subtitle')}</p>
      </div>

      <form className="kv-panel" onSubmit={submit}>
        <Field
          label={t('admin.reconciliation.tenant')}
          value={tenantId}
          required
          onChange={(e) => setTenantId(e.target.value)}
        />
        <label className="kv-field">
          <span>{t('admin.reconciliation.state')}</span>
          <select value={state} onChange={(e) => setState(e.target.value as 'open' | 'closed')}>
            <option value="open">{t('admin.reconciliation.open')}</option>
            <option value="closed">{t('admin.reconciliation.closed')}</option>
          </select>
        </label>
        <Button type="submit" disabled={loading}>
          {t('admin.reconciliation.load')}
        </Button>
      </form>

      {error ? <Alert tone="error" title={error} /> : null}
      {notice ? <Alert tone="success" title={notice} /> : null}

      {loading && !items ? (
        <Skeleton shape="card" />
      ) : items && items.length === 0 ? (
        <EmptyState icon="check" title={t('admin.reconciliation.empty')} />
      ) : items ? (
        <ul className="kv-stack" aria-label={t('admin.reconciliation.title')}>
          {items.map((i) => (
            <li key={i.issue_id} className="kv-panel kv-stack">
              <h2>{t(`admin.reconciliation.kinds.${i.kind}`)}</h2>
              <dl className="kv-stat-grid">
                <div className="kv-stat">
                  <dt>{t('admin.reconciliation.run_date')}</dt>
                  <dd>{i.run_date}</dd>
                </div>
                <div className="kv-stat">
                  <dt>{t('admin.reconciliation.expected')}</dt>
                  <dd>{money(i.expected_cents)}</dd>
                </div>
                <div className="kv-stat">
                  <dt>{t('admin.reconciliation.actual')}</dt>
                  <dd>{money(i.actual_cents)}</dd>
                </div>
              </dl>
              <p className="kv-muted">
                {t('admin.reconciliation.refs')}:{' '}
                {Object.entries(i.refs)
                  .map(([k, v]) => `${k} ${v}`)
                  .join(' · ')}
              </p>
              {i.state === 'open' ? (
                <CloseForm
                  tenantId={tenantId.trim()}
                  issue={i}
                  onClosed={() => {
                    setNotice(t('admin.reconciliation.closed_ok'));
                    void load();
                  }}
                />
              ) : (
                <p>
                  {t('admin.reconciliation.closed_at')}{' '}
                  {i.closed_at ? when.format(new Date(i.closed_at)) : '—'}: {i.justification}
                </p>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

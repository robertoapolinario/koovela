import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { t } from '@koovela/i18n';
import { evaluateFlagsForClient } from '@koovela/sdk/backoffice';
import { getActiveSupportSession } from '@koovela/sdk/identity';
import {
  financeSummary,
  listTenantChargebacks,
  type ChargebackItem,
  type FinanceSummary,
  type FinanceTotals,
} from '@koovela/sdk/payments';
import { Alert, Button, EmptyState, Field, Skeleton } from '@koovela/ui-web';
import { problemDetail, useCurrentBusiness } from '../business.ts';
import { RefundAction } from '../components/payments/RefundAction.tsx';

/**
 * P21 · Financeiro: recebimentos e split (Figma 14:2693; spec 012 US6 T046 e US7 T052; REQ-PAG-070/071).
 * Recebido, a receber, taxas, estornos e chargebacks por período, meio e filial, com o split de cada
 * pagamento e a exportação em planilha. O Gerente vê só as filiais do próprio escopo (o servidor filtra).
 * Meta SC-009: o total do mês por meio e filial na primeira tela, sem cliques (o período abre no mês atual).
 */
export const meta = () => [{ title: `${t('tenant.finance.title')} · Koovela` }];

type Totals = FinanceTotals;
type Summary = FinanceSummary;

/** Centavos (inteiro do contrato) em reais, sem passar por ponto flutuante. */
function money(value: number | bigint | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const v = BigInt(value);
  const abs = v < 0n ? -v : v;
  const reais = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${v < 0n ? '-' : ''}R$\u00a0${reais},${(abs % 100n).toString().padStart(2, '0')}`;
}
const date = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

function monthBounds(now = new Date()): { from: string; to: string } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const pad = (n: number) => String(n).padStart(2, '0');
  const last = new Date(y, m + 1, 0).getDate();
  return { from: `${y}-${pad(m + 1)}-01`, to: `${y}-${pad(m + 1)}-${pad(last)}` };
}

const TOTAL_KEYS = [
  'received_cents',
  'to_receive_cents',
  'psp_fees_cents',
  'koovela_fees_cents',
  'refunds_cents',
  'chargebacks_cents',
] as const;

function TotalsTable({
  rows,
  label,
}: {
  rows: readonly { key: string; name: string; totals: Totals }[];
  label: string;
}) {
  return (
    <div className="kv-table-wrap">
      <table className="kv-table">
        <thead>
          <tr>
            <th scope="col">{label}</th>
            {TOTAL_KEYS.map((k) => (
              <th key={k} scope="col" className="kv-num">
                {t(`tenant.finance.totals.${k}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.name}</th>
              {TOTAL_KEYS.map((k) => (
                <td key={k} className="kv-num">
                  {money(r.totals[k])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function FinancePage() {
  const [paymentsEnabled, setPaymentsEnabled] = useState(false);
  const [flagsLoaded, setFlagsLoaded] = useState(false);
  const [isSupportSession, setIsSupportSession] = useState(false);
  const { branches } = useCurrentBusiness();
  const [period, setPeriod] = useState(monthBounds);
  const [branchId, setBranchId] = useState('');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [chargebacks, setChargebacks] = useState<readonly ChargebackItem[]>([]);
  const [chargebacksError, setChargebacksError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    let active = true;
    void evaluateFlagsForClient()
      .then((res) => {
        if (active && res.status === 200 && res.data?.flags)
          setPaymentsEnabled(Boolean(res.data.flags['payments.enabled']));
      })
      .catch(() => {
        // Mantém valor seguro (false) em caso de falha na avaliação das flags.
      })
      .finally(() => {
        if (active) setFlagsLoaded(true);
      });
    void getActiveSupportSession()
      .then((res) => {
        if (active) setIsSupportSession(res.status === 200 && res.data.session !== null);
      })
      .catch(() => {
        if (active) setIsSupportSession(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const params = useCallback(
    (format: 'json' | 'xlsx') => ({
      from: period.from,
      to: period.to,
      ...(branchId ? { branch_id: branchId } : {}),
      format,
    }),
    [period, branchId],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    const r = await financeSummary(params('json')).catch(() => undefined);
    setLoading(false);
    if (r?.status === 200) setSummary(r.data as unknown as Summary);
    else setError(problemDetail(r?.data, t('tenant.finance.error')));
  }, [params]);

  const loadChargebacks = useCallback(async () => {
    setChargebacksError(undefined);
    const r = await listTenantChargebacks({ limit: 50 }).catch(() => undefined);
    if (r?.status === 200 && Array.isArray(r.data?.items)) {
      setChargebacks(r.data.items);
    } else if (!r || r.status !== 403) {
      setChargebacksError(problemDetail(r?.data, t('tenant.finance.chargebacks.error')));
    }
  }, []);

  useEffect(() => {
    if (paymentsEnabled) {
      void load();
      void loadChargebacks();
    }
    // Carrega ao abrir; depois, só pelo botão "Atualizar" (o período muda em dois campos).
  }, [paymentsEnabled]);

  async function exportXlsx() {
    setExporting(true);
    const r = await financeSummary(params('xlsx')).catch(() => undefined);
    setExporting(false);
    if (r?.status !== 200) return setError(problemDetail(r?.data, t('tenant.finance.error')));
    const blob = new Blob([r.data as unknown as ArrayBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `financeiro-${period.from}-a-${period.to}.xlsx`;
    a.click();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void load();
  }

  const branchName = (id: string | null) =>
    id === null
      ? t('tenant.finance.no_branch')
      : (branches.find((b) => b.branch_id === id)?.name ?? t('tenant.finance.branch_unknown'));

  return (
    <section className="kv-stack kv-finance" data-screen-code="P21">
      <div>
        <h1>{t('tenant.finance.title')}</h1>
        <p className="kv-muted">{t('tenant.finance.subtitle')}</p>
      </div>

      {!flagsLoaded ? (
        <Skeleton shape="card" />
      ) : !paymentsEnabled ? (
        <Alert tone="warning" title={t('payments.refund.feature_disabled')} />
      ) : (
        <>
          <form
            className="kv-panel kv-row"
            onSubmit={submit}
            aria-label={t('tenant.finance.filters')}
          >
            <Field
              label={t('tenant.finance.from')}
              type="date"
              value={period.from}
              required
              onChange={(e) => setPeriod((p) => ({ ...p, from: e.target.value }))}
            />
            <Field
              label={t('tenant.finance.to')}
              type="date"
              value={period.to}
              required
              onChange={(e) => setPeriod((p) => ({ ...p, to: e.target.value }))}
            />
            {branches.length > 1 ? (
              <label className="kv-field">
                <span>{t('tenant.finance.branch')}</span>
                <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                  <option value="">{t('tenant.finance.all_branches')}</option>
                  {branches.map((b) => (
                    <option key={b.branch_id} value={b.branch_id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {/* Botão comum: o único submit da tela é o do estorno manual (RefundAction). */}
            <Button type="button" disabled={loading} onClick={() => void load()}>
              {t('tenant.finance.refresh')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={exporting || !summary}
              onClick={() => void exportXlsx()}
            >
              {t('tenant.finance.export')}
            </Button>
          </form>

          {error ? <Alert tone="error" title={error} /> : null}

          {loading && !summary ? (
            <Skeleton shape="card" />
          ) : summary &&
            summary.totals.payments === 0 &&
            summary.totals.refunds_cents === 0 &&
            summary.totals.chargebacks_cents === 0 ? (
            <EmptyState icon="wallet" title={t('tenant.finance.empty_title')}>
              <p>{t('tenant.finance.empty_desc')}</p>
            </EmptyState>
          ) : summary ? (
            <>
              <dl className="kv-stat-grid" aria-label={t('tenant.finance.totals_label')}>
                {TOTAL_KEYS.map((k) => (
                  <div key={k} className="kv-stat">
                    <dt>{t(`tenant.finance.totals.${k}`)}</dt>
                    <dd>{money(summary.totals[k])}</dd>
                  </div>
                ))}
              </dl>

              <section className="kv-panel kv-stack" aria-labelledby="by-method">
                <h2 id="by-method">{t('tenant.finance.by_method')}</h2>
                <TotalsTable
                  label={t('tenant.finance.method')}
                  rows={summary.by_method.map((m) => ({
                    key: m.method,
                    name: t(`tenant.finance.methods.${m.method}`),
                    totals: m,
                  }))}
                />
              </section>

              <section className="kv-panel kv-stack" aria-labelledby="by-branch">
                <h2 id="by-branch">{t('tenant.finance.by_branch')}</h2>
                <TotalsTable
                  label={t('tenant.finance.branch')}
                  rows={summary.by_branch.map((b) => ({
                    key: b.branch_id ?? 'none',
                    name: branchName(b.branch_id),
                    totals: b,
                  }))}
                />
              </section>

              <section className="kv-panel kv-stack" aria-labelledby="payments-list">
                <h2 id="payments-list">{t('tenant.finance.payments')}</h2>
                {summary.truncated ? (
                  <Alert tone="info" title={t('tenant.finance.truncated')} />
                ) : null}
                <div className="kv-table-wrap">
                  <table className="kv-table">
                    <thead>
                      <tr>
                        <th scope="col">{t('tenant.finance.date')}</th>
                        <th scope="col">{t('tenant.finance.method')}</th>
                        <th scope="col">{t('tenant.finance.branch')}</th>
                        <th scope="col" className="kv-num">
                          {t('tenant.finance.amount')}
                        </th>
                        <th scope="col" className="kv-num">
                          {t('tenant.finance.fees')}
                        </th>
                        <th scope="col" className="kv-num">
                          {t('tenant.finance.refunded')}
                        </th>
                        <th scope="col">{t('tenant.finance.split')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.payments.map((p) => (
                        <tr key={p.payment_id}>
                          <td>{date.format(new Date(p.created_at))}</td>
                          <td>{t(`tenant.finance.methods.${p.method}`)}</td>
                          <td>{branchName(p.branch_id)}</td>
                          <td className="kv-num">{money(p.amount_cents)}</td>
                          <td className="kv-num">
                            {money(BigInt(p.psp_fee_cents) + BigInt(p.koovela_fee_cents))}
                          </td>
                          <td className="kv-num">{money(p.refunded_cents)}</td>
                          <td>
                            {p.split.length === 0
                              ? t('tenant.finance.no_split')
                              : p.split
                                  .map(
                                    (s) =>
                                      `${t(`tenant.finance.parties.${s.party}`)}: ${money(s.amount_cents)}`,
                                  )
                                  .join(' · ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          ) : null}

          <section className="kv-panel kv-stack" aria-labelledby="chargebacks-section-title" data-testid="finance-chargebacks">
            <h2 id="chargebacks-section-title">{t('tenant.finance.chargebacks.title')}</h2>
            {chargebacksError ? <Alert tone="error" title={chargebacksError} /> : null}
            {!chargebacksError && chargebacks.length === 0 ? (
              <p className="kv-muted">{t('tenant.finance.chargebacks.empty')}</p>
            ) : chargebacks.length > 0 ? (
              <div className="kv-table-wrap">
                <table className="kv-table">
                  <thead>
                    <tr>
                      <th scope="col">{t('tenant.finance.chargebacks.payment')}</th>
                      <th scope="col" className="kv-num">{t('tenant.finance.chargebacks.amount')}</th>
                      <th scope="col">{t('tenant.finance.chargebacks.reason')}</th>
                      <th scope="col">{t('tenant.finance.chargebacks.due_at')}</th>
                      <th scope="col">{t('tenant.finance.chargebacks.state')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {chargebacks.map((cb) => (
                      <tr key={cb.id}>
                        <td>{cb.payment_id}</td>
                        <td className="kv-num">{money(cb.amount_cents)}</td>
                        <td>{cb.reason_code ?? '—'}</td>
                        <td>{cb.due_at ? date.format(new Date(cb.due_at)) : '—'}</td>
                        <td>{t(`tenant.finance.chargebacks.states.${cb.state}`)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>

          <section className="kv-panel kv-stack" aria-labelledby="refund-section-title">
            <h2 id="refund-section-title">{t('tenant.finance.refund_section')}</h2>
            <RefundAction isSupportSession={isSupportSession} />
          </section>
        </>
      )}
    </section>
  );
}

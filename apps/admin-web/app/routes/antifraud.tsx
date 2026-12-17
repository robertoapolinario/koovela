import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { t } from '@koovela/i18n';
import { evaluateFlagsForClient } from '@koovela/sdk/backoffice';
import { stepUp } from '@koovela/sdk/identity';
import {
  adminManualRefund,
  listChargebacks,
  type ChargebackItem,
  type ListChargebacksState,
  type ManualRefundResponse,
  type ProblemResponse,
} from '@koovela/sdk/payments';
import { Alert, Button, Chip, EmptyState, Field, OtpField, Skeleton } from '@koovela/ui-web';

/**
 * G08 · Antifraude, estornos e chargebacks (Spec 012 US6, T046, REQ-PAG-052/053/054/055; Figma 18:1040).
 */
export const meta = () => [{ title: `${t('admin.antifraud.title')} · Koovela` }];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FLAG_DEFAULTS = {
  'payments.enabled': false,
} as const;

type PaymentFlagKey = keyof typeof FLAG_DEFAULTS;
type ChargebackStateFilter = 'all' | ListChargebacksState;
type UiProblem = { readonly title: string; readonly detail?: string };

const CHARGEBACK_STATES: readonly ChargebackStateFilter[] = [
  'all',
  'opened',
  'evidence_submitted',
  'won',
  'lost',
];

function usePaymentFlags() {
  const [values, setValues] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let active = true;
    void evaluateFlagsForClient()
      .then((r) => {
        if (!active) return;
        if (r.status === 200 && r.data?.flags) {
          setValues(r.data.flags);
        }
      })
      .catch(() => {
        // Mantém valor seguro (desabilitado) em caso de falha de rede.
      });
    return () => {
      active = false;
    };
  }, []);

  const useFlag = useCallback(
    (key: PaymentFlagKey): boolean => (key in values ? Boolean(values[key]) : FLAG_DEFAULTS[key]),
    [values],
  );

  return { useFlag };
}

function nextIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseBrlToCents(raw: string): bigint | null {
  const cleaned = raw
    .trim()
    .replace(/^R\$\s*/i, '')
    .trim();
  if (!cleaned) return null;

  let whole = '';
  let frac = '00';

  if (/^\d{1,3}(\.\d{3})*,\d{1,2}$/.test(cleaned) || /^\d+,\d{1,2}$/.test(cleaned)) {
    const [w, f] = cleaned.split(',');
    whole = (w ?? '').replace(/\./g, '');
    frac = (f ?? '').padEnd(2, '0');
  } else if (/^\d+\.\d{1,2}$/.test(cleaned)) {
    const [w, f] = cleaned.split('.');
    whole = w ?? '';
    frac = (f ?? '').padEnd(2, '0');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    whole = cleaned.replace(/\./g, '');
  } else if (/^\d+$/.test(cleaned)) {
    whole = cleaned;
  } else {
    return null;
  }

  return BigInt(whole) * 100n + BigInt(frac);
}

function formatBrl(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const reais = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const rem = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}R$\u00a0${reais},${rem}`;
}

function formatDueAt(iso: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Sao_Paulo',
  }).format(parsed);
}

function problemFrom(data: unknown, fallbackTitle: string, fallbackDetail?: string): UiProblem {
  const p = data as Partial<ProblemResponse> | undefined;
  return {
    title: p?.title?.trim() || fallbackTitle,
    ...(p?.detail?.trim() ? { detail: p.detail.trim() } : fallbackDetail ? { detail: fallbackDetail } : {}),
  };
}

function evidenceSummary(evidence: ChargebackItem['evidence']): string {
  if (!evidence) return t('admin.antifraud.evidence_none');
  const keys = Object.keys(evidence);
  if (keys.length === 0) return t('admin.antifraud.evidence_none');
  return `${t('admin.antifraud.evidence_present')} (${keys.join(', ')})`;
}

export default function Antifraud() {
  const { useFlag } = usePaymentFlags();
  const paymentsEnabled = useFlag('payments.enabled');

  // Estado do formulário de estorno manual (Gestão)
  const [refundTenantId, setRefundTenantId] = useState('');
  const [paymentId, setPaymentId] = useState('');
  const [amountBrl, setAmountBrl] = useState('');
  const [reason, setReason] = useState('');
  const [needsStepUp, setNeedsStepUp] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundError, setRefundError] = useState<UiProblem | null>(null);
  const [refundResult, setRefundResult] = useState<ManualRefundResponse | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);

  // Estado do painel de chargebacks
  const [cbTenantId, setCbTenantId] = useState('');
  const [cbStateFilter, setCbStateFilter] = useState<ChargebackStateFilter>('all');
  const [cbLoading, setCbLoading] = useState(false);
  const [cbHasLoaded, setCbHasLoaded] = useState(false);
  const [cbQueriedTenant, setCbQueriedTenant] = useState<string | null>(null);
  const [cbError, setCbError] = useState<UiProblem | null>(null);
  const [chargebacks, setChargebacks] = useState<ChargebackItem[]>([]);

  function resetStepUpAttempt() {
    if (needsStepUp) {
      setNeedsStepUp(false);
      setOtpCode('');
      idempotencyKeyRef.current = null;
    }
  }

  async function executeRefund(idempotencyKey: string, parsedCents: bigint) {
    const response = await adminManualRefund(
      paymentId.trim(),
      {
        amount: {
          amount_cents: Number(parsedCents),
          currency: 'BRL',
        },
        reason: reason.trim(),
      },
      { tenant_id: refundTenantId.trim() },
      { headers: { 'Idempotency-Key': idempotencyKey } },
    );

    if (response.status === 201) {
      setRefundResult(response.data);
      setNeedsStepUp(false);
      setOtpCode('');
      idempotencyKeyRef.current = null;
      return;
    }

    if (response.status === 403 && response.data?.code === 'identity.step_up_required') {
      setNeedsStepUp(true);
      setRefundError(null);
      return;
    }

    if (response.status === 403) {
      setRefundError(problemFrom(response.data, t('payments.refund.forbidden'), t('payments.refund.forbidden')));
      return;
    }

    setRefundError(problemFrom(response.data, t('payments.refund.error_generic'), t('payments.refund.error_generic')));
  }

  async function handleRefundSubmit(e: FormEvent) {
    e.preventDefault();
    setRefundError(null);
    setRefundResult(null);

    const tenantTrimmed = refundTenantId.trim();
    const paymentTrimmed = paymentId.trim();
    const reasonTrimmed = reason.trim();
    const parsedCents = parseBrlToCents(amountBrl);

    if (!UUID_RE.test(tenantTrimmed)) {
      setRefundError({
        title: t('errors.platform.validation_failed.title'),
        detail: t('admin.antifraud.select_tenant_hint'),
      });
      return;
    }

    if (!paymentTrimmed || paymentTrimmed.length > 64) {
      setRefundError({
        title: t('errors.platform.validation_failed.title'),
        detail: t('errors.platform.validation_failed.detail'),
      });
      return;
    }

    if (parsedCents === null || parsedCents <= 0n) {
      setRefundError({
        title: t('errors.platform.validation_failed.title'),
        detail: t('payments.refund.validation_amount'),
      });
      return;
    }

    if (reasonTrimmed.length < 5 || reasonTrimmed.length > 500) {
      setRefundError({
        title: t('errors.platform.validation_failed.title'),
        detail: t('payments.refund.validation_reason'),
      });
      return;
    }

    setRefundBusy(true);
    try {
      if (needsStepUp) {
        const stepUpRes = await stepUp({ method: 'totp', code: otpCode });
        if (stepUpRes.status !== 200) {
          setRefundError(
            problemFrom(stepUpRes.data, t('payments.refund.step_up_title'), t('payments.refund.error_generic')),
          );
          return;
        }
        const key = idempotencyKeyRef.current ?? nextIdempotencyKey();
        idempotencyKeyRef.current = key;
        await executeRefund(key, parsedCents);
        return;
      }

      const key = nextIdempotencyKey();
      idempotencyKeyRef.current = key;
      await executeRefund(key, parsedCents);
    } catch {
      setRefundError({
        title: t('payments.refund.error_generic'),
      });
    } finally {
      setRefundBusy(false);
    }
  }

  const fetchChargebacks = useCallback(async (tenantId: string, state: ChargebackStateFilter) => {
    const trimmed = tenantId.trim();
    if (!UUID_RE.test(trimmed)) {
      setCbError({
        title: t('errors.platform.validation_failed.title'),
        detail: t('admin.antifraud.select_tenant_hint'),
      });
      setCbHasLoaded(false);
      setChargebacks([]);
      return;
    }

    setCbLoading(true);
    setCbError(null);
    try {
      const response = await listChargebacks({
        tenant_id: trimmed,
        ...(state !== 'all' ? { state } : {}),
      });
      if (response.status === 200) {
        setChargebacks(response.data.items);
        setCbQueriedTenant(trimmed);
        setCbHasLoaded(true);
        return;
      }
      setChargebacks([]);
      setCbHasLoaded(false);
      setCbError(problemFrom(response.data, t('errors.platform.internal_error.title')));
    } catch {
      setChargebacks([]);
      setCbHasLoaded(false);
      setCbError({ title: t('errors.platform.internal_error.title') });
    } finally {
      setCbLoading(false);
    }
  }, []);

  function handleChargebacksSubmit(e: FormEvent) {
    e.preventDefault();
    void fetchChargebacks(cbTenantId, cbStateFilter);
  }

  function handleStateChipClick(nextState: ChargebackStateFilter) {
    setCbStateFilter(nextState);
    if (cbQueriedTenant && UUID_RE.test(cbTenantId.trim())) {
      void fetchChargebacks(cbTenantId, nextState);
    }
  }

  return (
    <section className="kv-stack" data-screen-code="G08">
      <div>
        <h1>{t('admin.antifraud.title')}</h1>
        <p className="kv-muted">{t('admin.antifraud.subtitle')}</p>
      </div>

      {!paymentsEnabled ? (
        <div data-testid="payments-disabled-alert">
          <Alert tone="warning" title={t('payments.refund.feature_disabled')} />
        </div>
      ) : (
        <>
          <form
            className="kv-panel kv-stack"
            onSubmit={(e) => void handleRefundSubmit(e)}
            aria-labelledby="refund-section-title"
            data-testid="admin-refund-form"
            noValidate
          >
            <h2 id="refund-section-title">{t('admin.antifraud.refund_section')}</h2>

            <Field
              label={t('admin.antifraud.tenant_id')}
              name="refund_tenant_id"
              value={refundTenantId}
              onChange={(e) => {
                setRefundTenantId(e.target.value);
                resetStepUpAttempt();
              }}
              required
            />

            <Field
              label={t('payments.refund.payment_id')}
              name="payment_id"
              value={paymentId}
              maxLength={64}
              onChange={(e) => {
                setPaymentId(e.target.value);
                resetStepUpAttempt();
              }}
              required
            />

            <Field
              label={t('payments.refund.amount_brl')}
              name="amount_brl"
              inputMode="decimal"
              value={amountBrl}
              onChange={(e) => {
                setAmountBrl(e.target.value);
                resetStepUpAttempt();
              }}
              required
            />

            <label className="kv-field">
              <span>{t('payments.refund.reason')}</span>
              <textarea
                className="kv-textarea"
                name="reason"
                rows={3}
                minLength={5}
                maxLength={500}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  resetStepUpAttempt();
                }}
                required
              />
            </label>

            {needsStepUp ? (
              <div className="kv-stack" data-testid="refund-step-up">
                <h3>{t('payments.refund.step_up_title')}</h3>
                <p className="kv-muted">{t('payments.refund.step_up_hint')}</p>
                <label className="kv-field" htmlFor="refund-step-up-otp">
                  <span>{t('payments.refund.step_up_code')}</span>
                </label>
                <OtpField id="refund-step-up-otp" value={otpCode} onChange={setOtpCode} />
              </div>
            ) : null}

            {refundError ? (
              <div data-testid="refund-error">
                <Alert tone="error" title={refundError.title}>
                  {refundError.detail ? <p>{refundError.detail}</p> : null}
                </Alert>
              </div>
            ) : null}

            {refundResult ? (
              <div data-testid="refund-success">
                <Alert tone="success" title={t('payments.refund.success_title')}>
                  <p>
                    {t('payments.refund.success_detail', {
                      refund_id: refundResult.refund_id,
                      state: refundResult.state,
                      psp_refund_ref: refundResult.psp_refund_ref,
                    })}
                  </p>
                  {refundResult.already_refunded ? <p>{t('payments.refund.already_refunded_notice')}</p> : null}
                  {refundResult.payout_debt_created ? <p>{t('payments.refund.payout_debt_notice')}</p> : null}
                  {refundResult.reversed_parts.length > 0 ? (
                    <div className="kv-stack">
                      <p>
                        <strong>{t('payments.refund.reversed_parts_title')}</strong>
                      </p>
                      <ul className="kv-plain kv-stack">
                        {refundResult.reversed_parts.map((part, idx) => (
                          <li key={`${part.party}-${part.payee_id ?? idx}`}>
                            {`${part.party}${part.payee_id ? ` (${part.payee_id})` : ''} · ${formatBrl(BigInt(part.amount_cents))} · ${part.status}`}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </Alert>
              </div>
            ) : null}

            <div className="kv-row">
              <Button
                type="submit"
                loading={refundBusy}
                disabled={refundBusy || (needsStepUp && otpCode.length !== 6)}
                data-testid="refund-submit-btn"
              >
                {refundBusy
                  ? t('payments.refund.submitting')
                  : needsStepUp
                    ? t('payments.refund.step_up_submit')
                    : t('payments.refund.submit')}
              </Button>
            </div>
          </form>

          <section className="kv-stack" aria-labelledby="chargebacks-section-title" data-testid="chargebacks-section">
            <h2 id="chargebacks-section-title">{t('admin.antifraud.chargebacks_section')}</h2>

            <form className="kv-audit-filters" onSubmit={handleChargebacksSubmit} noValidate>
              <Field
                label={t('admin.antifraud.tenant_id')}
                name="chargebacks_tenant_id"
                value={cbTenantId}
                onChange={(e) => setCbTenantId(e.target.value)}
              />

              <div className="kv-chips" role="group" aria-label={t('admin.antifraud.state_filter')}>
                {CHARGEBACK_STATES.map((state) => (
                  <Chip
                    key={state}
                    selected={cbStateFilter === state}
                    onClick={() => handleStateChipClick(state)}
                    label={t(`admin.antifraud.state_${state}`)}
                  />
                ))}
              </div>

              <Button type="submit" variant="secondary" loading={cbLoading} disabled={cbLoading} data-testid="load-chargebacks-btn">
                {t('admin.antifraud.load_chargebacks')}
              </Button>
            </form>

            {cbLoading ? (
              <Skeleton shape="card" />
            ) : cbError ? (
              <div data-testid="chargebacks-error">
                <Alert tone="error" title={cbError.title}>
                  {cbError.detail ? <p>{cbError.detail}</p> : null}
                </Alert>
              </div>
            ) : !cbHasLoaded ? (
              <EmptyState icon="shield" title={t('admin.antifraud.chargebacks_section')}>
                <p>{t('admin.antifraud.select_tenant_hint')}</p>
              </EmptyState>
            ) : chargebacks.length === 0 ? (
              <EmptyState icon="shield" title={t('admin.antifraud.chargebacks_section')}>
                <p>{t('admin.antifraud.empty_chargebacks')}</p>
              </EmptyState>
            ) : (
              <table className="kv-table" data-testid="chargebacks-table">
                <thead>
                  <tr>
                    <th scope="col">{t('admin.antifraud.col_id')}</th>
                    <th scope="col">{t('admin.antifraud.col_payment')}</th>
                    <th scope="col">{t('admin.antifraud.col_amount')}</th>
                    <th scope="col">{t('admin.antifraud.col_reason')}</th>
                    <th scope="col">{t('admin.antifraud.col_due_at')}</th>
                    <th scope="col">{t('admin.antifraud.col_state')}</th>
                    <th scope="col">{t('admin.antifraud.col_evidence')}</th>
                  </tr>
                </thead>
                <tbody>
                  {chargebacks.map((item) => (
                    <tr key={item.id} data-testid="chargeback-row">
                      <td>
                        <span className="kv-cell-text">
                          <strong>{item.id}</strong>
                          {item.psp_chargeback_ref ? <small>{item.psp_chargeback_ref}</small> : null}
                        </span>
                      </td>
                      <td>{item.payment_id}</td>
                      <td>{formatBrl(BigInt(item.amount_cents))}</td>
                      <td>{item.reason_code ?? '—'}</td>
                      <td>{formatDueAt(item.due_at)}</td>
                      <td>
                        <span
                          className="kv-badge"
                          data-status={item.state === 'won' ? 'confirmed' : 'pending'}
                        >
                          {t(`admin.antifraud.state_${item.state}`)}
                        </span>
                      </td>
                      <td>{evidenceSummary(item.evidence)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      <EmptyState icon="alert" title={t('admin.antifraud.risk_alerts_title')}>
        <p>{t('admin.antifraud.risk_alerts_desc')}</p>
      </EmptyState>
    </section>
  );
}

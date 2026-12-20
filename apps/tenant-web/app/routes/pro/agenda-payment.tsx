import { useEffect, useRef, useState } from 'react';
import { t } from '@koovela/i18n';
import {
  createPaymentRequest,
  recordOnSitePayment,
  voidOnSitePayment,
  type OnSitePaymentResponse,
  type PaymentRequest,
  type ProblemResponse,
} from '@koovela/sdk/payments';
import { Alert, Button, Chip, Field } from '@koovela/ui-web';
import { parseBrlToCents } from '../../components/payments/RefundAction.tsx';

type OnSiteMethod = 'on_site_cash' | 'on_site_card_terminal' | 'on_site_pix' | 'on_site_other';

const METHOD_KEYS: readonly OnSiteMethod[] = [
  'on_site_cash',
  'on_site_card_terminal',
  'on_site_pix',
  'on_site_other',
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function nextIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `onsite-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * KD8 · Pagamento do atendimento (Figma; Spec 012 US4 T038/T080): Registro rápido de pagamento no local
 * (≤ 15 s, SC-008), anulação conforme janela de 24 h (REQ-PAG-031) e pedido de pagamento pelo app (REQ-PAG-026).
 */
export function meta() {
  return [{ title: `${t('payments.on_site.title')} · Koovela` }];
}

export default function ProAgendaPaymentPage() {
  const [appointmentId, setAppointmentId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [method, setMethod] = useState<OnSiteMethod>('on_site_cash');
  const [amountReais, setAmountReais] = useState('100,00');
  const [requestKind, setRequestKind] = useState<'remainder' | 'difference'>('remainder');
  const [busy, setBusy] = useState<'record' | 'void' | 'request' | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastPayment, setLastPayment] = useState<OnSitePaymentResponse | null>(null);
  const [lastRequest, setLastRequest] = useState<PaymentRequest | null>(null);

  const idemKeyRef = useRef<string | null>(null);
  const idemSigRef = useRef<string>('');

  // Lê parâmetros da URL sem exigir contexto de Router em renderToStaticMarkup (agenda-payment.test.tsx).
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const appt = params.get('appointment_id');
    const branch = params.get('branch_id');
    if (appt) setAppointmentId(appt);
    if (branch) setBranchId(branch);
  }, []);

  async function handleRecordOnSite() {
    if (busy) return;
    setStatusMessage(null);
    setErrorMessage(null);

    const trimmedAppt = appointmentId.trim();
    if (!UUID_RE.test(trimmedAppt)) {
      setErrorMessage(t('payments.on_site.validation_appointment'));
      return;
    }
    const cents = parseBrlToCents(amountReais);
    if (cents === null || cents <= 0n) {
      setErrorMessage(t('payments.on_site.validation_amount'));
      return;
    }

    const sig = `${trimmedAppt}:${method}:${cents.toString()}:${branchId.trim()}`;
    if (!idemKeyRef.current || idemSigRef.current !== sig) {
      idemKeyRef.current = nextIdempotencyKey();
      idemSigRef.current = sig;
    }

    setBusy('record');
    try {
      const res = await recordOnSitePayment(
        trimmedAppt,
        {
          method,
          ...(UUID_RE.test(branchId.trim()) ? { branch_id: branchId.trim() } : {}),
          amount: { amount_cents: Number(cents), currency: 'BRL' },
        },
        { headers: { 'Idempotency-Key': idemKeyRef.current } },
      );
      if (res.status === 201) {
        idemKeyRef.current = null;
        idemSigRef.current = '';
        setLastPayment(res.data);
        setStatusMessage(
          t('payments.on_site.recorded_ok', {
            method: t(`payments.on_site.methods.${method}`),
            amount: amountReais,
          }),
        );
        return;
      }
      const problem = res.data as ProblemResponse | undefined;
      setErrorMessage(problem?.detail ?? t('payments.on_site.error_generic'));
    } catch {
      setErrorMessage(t('payments.on_site.error_generic'));
    } finally {
      setBusy(null);
    }
  }

  async function handleVoidLastPayment() {
    if (!lastPayment || busy) return;
    setStatusMessage(null);
    setErrorMessage(null);
    setBusy('void');
    try {
      const res = await voidOnSitePayment(lastPayment.payment_id);
      if (res.status === 200) {
        setStatusMessage(t('payments.on_site.voided_ok', { payment_id: res.data.payment_id }));
        setLastPayment(null);
        return;
      }
      const problem = res.data as ProblemResponse | undefined;
      if (res.status === 403 && problem?.code === 'payments.void_owner_only') {
        setErrorMessage(t('payments.on_site.void_owner_only'));
        return;
      }
      setErrorMessage(problem?.detail ?? t('payments.on_site.error_generic'));
    } catch {
      setErrorMessage(t('payments.on_site.error_generic'));
    } finally {
      setBusy(null);
    }
  }

  async function handleCreatePaymentRequest() {
    if (busy) return;
    setStatusMessage(null);
    setErrorMessage(null);

    const trimmedAppt = appointmentId.trim();
    if (!UUID_RE.test(trimmedAppt)) {
      setErrorMessage(t('payments.on_site.validation_appointment'));
      return;
    }
    const cents = parseBrlToCents(amountReais);
    if (cents === null || cents <= 0n) {
      setErrorMessage(t('payments.on_site.validation_amount'));
      return;
    }

    setBusy('request');
    try {
      const res = await createPaymentRequest({
        appointment_id: trimmedAppt,
        kind: requestKind,
        amount: { amount_cents: Number(cents), currency: 'BRL' },
      });
      if (res.status === 201) {
        setLastRequest(res.data);
        setStatusMessage(
          t('payments.on_site.request_ok', {
            kind: t(`payments.on_site.request_kind_${requestKind}`),
            amount: amountReais,
          }),
        );
        return;
      }
      const problem = res.data as ProblemResponse | undefined;
      setErrorMessage(problem?.detail ?? t('payments.on_site.error_generic'));
    } catch {
      setErrorMessage(t('payments.on_site.error_generic'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="kv-form-page" data-width="wide" data-screen-code="KD8">
      <h1>{t('payments.on_site.title')}</h1>
      <p>{t('payments.on_site.subtitle')}</p>

      <div role="group" aria-label={t('payments.on_site.method_group_label')} className="kv-chip-group">
        {METHOD_KEYS.map((key) => (
          <Chip
            key={key}
            label={t(`payments.on_site.methods.${key}`)}
            selected={method === key}
            onClick={() => setMethod(key)}
          />
        ))}
      </div>

      <div className="kv-form-fields">
        <Field
          label={t('payments.on_site.appointment_id_label')}
          name="appointment_id"
          value={appointmentId}
          onChange={(e) => setAppointmentId(e.target.value)}
        />
        <Field
          label={t('payments.on_site.amount_label')}
          name="amount_brl"
          inputMode="decimal"
          value={amountReais}
          onChange={(e) => setAmountReais(e.target.value)}
        />
        <label className="kv-field">
          <span>{t('payments.on_site.request_kind_label')}</span>
          <select
            value={requestKind}
            onChange={(e) => setRequestKind(e.target.value as 'remainder' | 'difference')}
          >
            <option value="remainder">{t('payments.on_site.request_kind_remainder')}</option>
            <option value="difference">{t('payments.on_site.request_kind_difference')}</option>
          </select>
        </label>
      </div>

      <div className="kv-form-actions">
        <Button type="button" disabled={busy !== null} onClick={() => void handleRecordOnSite()}>
          {busy === 'record' ? t('payments.on_site.recording') : t('payments.on_site.record_btn')}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={busy !== null}
          onClick={() => void handleCreatePaymentRequest()}
        >
          {busy === 'request' ? t('payments.on_site.requesting') : t('payments.on_site.request_btn')}
        </Button>
        {lastPayment ? (
          <Button
            type="button"
            variant="secondary"
            disabled={busy !== null}
            onClick={() => void handleVoidLastPayment()}
            data-testid="kd8-void-btn"
          >
            {busy === 'void' ? t('payments.on_site.voiding') : t('payments.on_site.void_btn')}
          </Button>
        ) : null}
      </div>

      {errorMessage ? <Alert tone="error" title={errorMessage} /> : null}
      {statusMessage ? (
        <div className="kv-stack" role="status" aria-live="polite" data-testid="kd8-status">
          <p>{statusMessage}</p>
          {lastRequest ? (
            <p className="kv-muted" data-testid="kd8-request-link">
              {t('payments.on_site.request_link_hint', { path: lastRequest.pay_path })}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

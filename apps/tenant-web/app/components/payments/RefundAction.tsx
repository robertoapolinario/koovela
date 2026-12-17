import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { t } from '@koovela/i18n';
import { stepUp } from '@koovela/sdk/identity';
import { manualRefund, type ManualRefundResponse, type ProblemResponse } from '@koovela/sdk/payments';
import { Alert, Button, Field, OtpField } from '@koovela/ui-web';

export interface RefundActionProps {
  readonly paymentId?: string;
  readonly refundableCents?: bigint;
  readonly canRefund?: boolean;
  readonly isSupportSession?: boolean;
  readonly onRefunded?: (res: ManualRefundResponse) => void;
}

const brlFormatter = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function formatBrl(value: bigint): string {
  return brlFormatter.format(Number(value) / 100);
}

/** Converte entrada em reais (ex.: "100,50", "1.234,56", "100.50") para centavos em bigint sem ponto flutuante. */
export function parseBrlToCents(raw: string): bigint | null {
  const cleaned = raw.trim().replace(/^R\$\s*/i, '').trim();
  if (!cleaned) return null;
  let normalized = cleaned;
  if (normalized.includes(',')) {
    if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}$/.test(normalized)) return null;
    normalized = normalized.replace(/\./g, '').replace(',', '.');
  } else if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
    return null;
  }
  const [wholePart = '0', fracPart = ''] = normalized.split('.');
  return BigInt(wholePart) * 100n + BigInt(fracPart.padEnd(2, '0'));
}

function nextIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `refund-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Ação de estorno manual para o painel do negócio (P21, Figma 14:2693; spec 012 US6, T046).
 * Envia POST /v1/tenant/payments/{payment_id}/refunds com Idempotency-Key reutilizada em retry de step-up MFA.
 */
export function RefundAction({
  paymentId,
  refundableCents,
  canRefund = true,
  isSupportSession = false,
  onRefunded,
}: RefundActionProps) {
  const reasonId = useId();
  const otpId = useId();
  const [paymentIdInput, setPaymentIdInput] = useState(paymentId ?? '');
  const [amountBrl, setAmountBrl] = useState('');
  const [reason, setReason] = useState('');
  const [amountError, setAmountError] = useState<string>();
  const [reasonError, setReasonError] = useState<string>();
  const [errorAlert, setErrorAlert] = useState<{ title: string; detail?: string } | null>(null);
  const [needsStepUp, setNeedsStepUp] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ManualRefundResponse | null>(null);

  const idempotencyKeyRef = useRef<string | null>(null);
  const payloadSignatureRef = useRef<string>('');

  useEffect(() => {
    if (paymentId !== undefined) {
      setPaymentIdInput(paymentId);
    }
  }, [paymentId]);

  const blocked = Boolean(isSupportSession) || canRefund === false;

  async function executeRefund(targetPaymentId: string, parsedValue: bigint, trimmedReason: string, idempotencyKey: string) {
    const res = await manualRefund(
      targetPaymentId,
      {
        amount: { amount_cents: Number(parsedValue), currency: 'BRL' },
        reason: trimmedReason,
      },
      { headers: { 'Idempotency-Key': idempotencyKey } },
    );

    if (res.status === 201) {
      idempotencyKeyRef.current = null;
      payloadSignatureRef.current = '';
      setNeedsStepUp(false);
      setOtpCode('');
      setErrorAlert(null);
      setResult(res.data);
      onRefunded?.(res.data);
      return;
    }

    const problem = res.data as ProblemResponse | undefined;
    if (res.status === 403 && problem?.code === 'identity.step_up_required') {
      setNeedsStepUp(true);
      setErrorAlert(null);
      return;
    }

    if (res.status === 403) {
      idempotencyKeyRef.current = null;
      payloadSignatureRef.current = '';
      setNeedsStepUp(false);
      setErrorAlert({
        title: problem?.code === 'authz.forbidden' || !problem?.title ? t('payments.refund.forbidden') : problem.title,
        ...(problem?.detail ? { detail: problem.detail } : {}),
      });
      return;
    }

    idempotencyKeyRef.current = null;
    payloadSignatureRef.current = '';
    setNeedsStepUp(false);
    setErrorAlert({
      title: problem?.title ?? t('payments.refund.error_generic'),
      ...(problem?.detail ? { detail: problem.detail } : {}),
    });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (blocked || busy) return;

    setAmountError(undefined);
    setReasonError(undefined);
    setErrorAlert(null);

    const targetPaymentId = paymentIdInput.trim();
    const parsedValue = parseBrlToCents(amountBrl);
    const trimmedReason = reason.trim();

    let invalid = false;
    if (!targetPaymentId) {
      setErrorAlert({ title: t('payments.refund.error_generic') });
      invalid = true;
    }
    if (parsedValue === null || parsedValue <= 0n) {
      setAmountError(t('payments.refund.validation_amount'));
      invalid = true;
    } else if (refundableCents !== undefined && parsedValue > refundableCents) {
      setAmountError(t('payments.refund.validation_exceeds'));
      invalid = true;
    }
    if (trimmedReason.length < 5 || trimmedReason.length > 500) {
      setReasonError(t('payments.refund.validation_reason'));
      invalid = true;
    }
    if (invalid || parsedValue === null) return;

    const signature = `${targetPaymentId}:${parsedValue.toString()}:${trimmedReason}`;
    if (!needsStepUp || !idempotencyKeyRef.current || payloadSignatureRef.current !== signature) {
      idempotencyKeyRef.current = nextIdempotencyKey();
      payloadSignatureRef.current = signature;
    }

    setBusy(true);
    try {
      if (needsStepUp) {
        const stepUpRes = await stepUp({ method: 'totp', code: otpCode });
        if (stepUpRes.status !== 200) {
          const problem = stepUpRes.data as ProblemResponse | undefined;
          setErrorAlert({
            title: problem?.title ?? t('payments.refund.error_generic'),
            ...(problem?.detail ? { detail: problem.detail } : {}),
          });
          return;
        }
      }
      await executeRefund(targetPaymentId, parsedValue, trimmedReason, idempotencyKeyRef.current);
    } catch {
      setErrorAlert({ title: t('payments.refund.error_generic') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="kv-stack" data-testid="refund-action">
      {isSupportSession ? (
        <Alert tone="warning" title={t('tenant.finance.support_session_blocked')} />
      ) : null}

      {!isSupportSession && canRefund === false ? (
        <Alert tone="error" title={t('payments.refund.forbidden')} />
      ) : null}

      {errorAlert ? (
        <Alert tone="error" title={errorAlert.title}>
          {errorAlert.detail ? <p>{errorAlert.detail}</p> : null}
        </Alert>
      ) : null}

      {result ? (
        <div className="kv-stack" data-testid="refund-result">
          <Alert tone="success" title={t('payments.refund.success_title')}>
            <p>
              {t('payments.refund.success_detail', {
                refund_id: result.refund_id,
                state: result.state,
                psp_refund_ref: result.psp_refund_ref,
              })}
            </p>
            {result.already_refunded ? <p>{t('payments.refund.already_refunded_notice')}</p> : null}
          </Alert>

          {result.payout_debt_created ? (
            <Alert tone="warning" title={t('payments.refund.payout_debt_notice')} />
          ) : null}

          {result.reversed_parts.length > 0 ? (
            <div className="kv-stack" data-testid="refund-reversed-parts">
              <h3>{t('payments.refund.reversed_parts_title')}</h3>
              <ul className="kv-plain kv-stack">
                {result.reversed_parts.map((part, idx) => (
                  <li key={`${part.party}-${part.payee_id ?? idx}`} className="kv-row">
                    <span>{part.party}</span>
                    <span className="kv-muted">{part.status}</span>
                    <strong>{formatBrl(BigInt(part.amount_cents))}</strong>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      <form className="kv-stack" onSubmit={(e) => void handleSubmit(e)} noValidate>
        <Field
          label={t('payments.refund.payment_id')}
          name="payment_id"
          value={paymentIdInput}
          onChange={(e) => setPaymentIdInput(e.target.value)}
          disabled={blocked || busy}
          required
        />

        <Field
          label={t('payments.refund.amount_brl')}
          name="amount_brl"
          inputMode="decimal"
          value={amountBrl}
          onChange={(e) => {
            setAmountBrl(e.target.value);
            if (amountError) setAmountError(undefined);
          }}
          error={amountError}
          disabled={blocked || busy}
          required
        />

        <div className="kv-field">
          <label htmlFor={reasonId}>{t('payments.refund.reason')}</label>
          <textarea
            id={reasonId}
            name="reason"
            className="kv-textarea"
            rows={3}
            minLength={5}
            maxLength={500}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              if (reasonError) setReasonError(undefined);
            }}
            aria-invalid={reasonError ? true : undefined}
            aria-describedby={reasonError ? `${reasonId}-err` : undefined}
            disabled={blocked || busy}
            required
          />
          {reasonError ? (
            <span id={`${reasonId}-err`} role="alert">
              {reasonError}
            </span>
          ) : null}
        </div>

        {needsStepUp ? (
          <div className="kv-panel kv-stack" data-testid="refund-step-up">
            <Alert tone="info" title={t('payments.refund.step_up_title')}>
              <p>{t('payments.refund.step_up_hint')}</p>
            </Alert>
            <div className="kv-field">
              <label htmlFor={otpId}>{t('payments.refund.step_up_code')}</label>
              <OtpField id={otpId} value={otpCode} onChange={setOtpCode} />
            </div>
          </div>
        ) : null}

        <div className="kv-row">
          <Button
            type="submit"
            loading={busy}
            disabled={blocked || busy || (needsStepUp && otpCode.length !== 6)}
          >
            {busy
              ? t('payments.refund.submitting')
              : needsStepUp
                ? t('payments.refund.step_up_submit')
                : t('payments.refund.submit')}
          </Button>
        </div>
      </form>
    </div>
  );
}

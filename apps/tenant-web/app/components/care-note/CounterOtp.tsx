import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { confirmCounterOtp, requestCareConsent } from '@koovela/sdk/care-notes';
import { Alert, Button, OtpField } from '@koovela/ui-web';
import { problemDetail } from '../../business.ts';

const RESEND_SECONDS = 60;
const formatMmSs = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

export interface CounterOtpProps {
  readonly consumerId: string;
  readonly consumerName: string;
  readonly businessId?: string | undefined;
  readonly onGranted: () => void;
  readonly onCancel: () => void;
}

/** Permissão por código no balcão (spec 020 US1, REQ-ANO-002; Figma 214:11351), usada na P10 e na KD2. */
export function CounterOtp({ consumerId, consumerName, businessId, onGranted, onCancel }: CounterOtpProps) {
  const [requestId, setRequestId] = useState<string | null>(null);
  const [phoneMasked, setPhoneMasked] = useState<string>('');
  const [code, setCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setInterval(() => setCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(id);
  }, [cooldown]);

  async function sendOtp() {
    if (!consumerId) return;
    setBusy(true);
    setError(null);
    try {
      const r = await requestCareConsent({
        consumer_id: consumerId,
        ...(businessId ? { business_id: businessId } : {}),
        channel: 'counter_otp',
      });
      if (r.status === 202) {
        setRequestId(r.data.request_id);
        setPhoneMasked(r.data.phone_masked ?? '');
        setCooldown(RESEND_SECONDS);
        setCode('');
      } else {
        setError(problemDetail(r.data, t('care.consent.error')));
      }
    } catch {
      setError(t('care.consent.error'));
    } finally {
      setBusy(false);
    }
  }

  async function confirmOtp() {
    if (!requestId || code.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      const r = await confirmCounterOtp(requestId, { code });
      if (r.status === 200) {
        onGranted();
      } else {
        setError(t('care.counter.otp_invalid'));
      }
    } catch {
      setError(t('care.counter.otp_invalid'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {requestId ? (
        <div className="kv-stack">
          <p className="kv-muted">{t('care.counter.subtitle', { phone: phoneMasked || '•••', consumer: consumerName })}</p>
          <label htmlFor="counter-otp">{t('care.counter.otp_label')}</label>
          <OtpField id="counter-otp" value={code} onChange={setCode} />
          <div>
            <Button type="button" variant="ghost" disabled={busy || cooldown > 0} onClick={() => void sendOtp()} data-testid="btn-resend-otp">
              {cooldown > 0 ? t('care.counter.resend_wait', { time: formatMmSs(cooldown) }) : t('care.counter.resend_now')}
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <Button type="button" disabled={busy} onClick={() => void sendOtp()} data-testid="btn-send-otp">
            {t('care.counter.send_code')}
          </Button>
        </div>
      )}

      <Alert tone="info" title={t('care.counter.info_title')}>
        {t('care.counter.info_body', { consumer: consumerName })}
      </Alert>

      {error ? <Alert tone="error" title={error} /> : null}

      <div className="kv-form-actions">
        <Button type="button" variant="secondary" onClick={() => onCancel()}>
          {t('care.counter.cancel')}
        </Button>
        {requestId ? (
          <Button type="button" disabled={busy || code.length !== 6} onClick={() => void confirmOtp()} data-testid="btn-confirm-otp">
            {t('care.counter.confirm')}
          </Button>
        ) : null}
      </div>
    </>
  );
}

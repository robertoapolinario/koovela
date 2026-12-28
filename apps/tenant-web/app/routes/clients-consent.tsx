import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { confirmCounterOtp, getConsumerCareConsentStatus, requestCareConsent, type TenantCareConsentStatus } from '@koovela/sdk/care-notes';
import { Alert, Button, EmptyScreen, OtpField, Skeleton } from '@koovela/ui-web';
import { problemDetail, useCurrentBusiness } from '../business.ts';

export const meta = () => [{ title: `${t('care.consent.nav_title')} · Koovela` }];

const RESEND_SECONDS = 60;
const formatMmSs = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

/** P10 · Pedido de consentimento por OTP no balcão (spec 020 US1, REQ-ANO-002; Figma 214:11351). */
export default function ClientsConsentRoute() {
  return useFlag('engagement.care_notes') ? <CounterConsentScreen /> : <EmptyScreen code="P10" title={t('care.consent.nav_title')} />;
}

function CounterConsentScreen() {
  const { business } = useCurrentBusiness();
  const [params] = useSearchParams();
  const consumerId = params.get('consumer_id') ?? '';
  const consumerName = params.get('consumer_name') ?? t('nav.tenant.clients');
  const [status, setStatus] = useState<TenantCareConsentStatus | null>(null);
  const [loading, setLoading] = useState(Boolean(consumerId));
  const [requestId, setRequestId] = useState<string | null>(null);
  const [phoneMasked, setPhoneMasked] = useState<string>('');
  const [code, setCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [granted, setGranted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!consumerId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void getConsumerCareConsentStatus({ consumer_id: consumerId, ...(business ? { business_id: business.business_id } : {}) })
      .then((r) => {
        if (r.status === 200) setStatus(r.data);
      })
      .finally(() => setLoading(false));
  }, [business, consumerId]);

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
        ...(business ? { business_id: business.business_id } : {}),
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
        setGranted(true);
      } else {
        setError(t('care.counter.otp_invalid'));
      }
    } catch {
      setError(t('care.counter.otp_invalid'));
    } finally {
      setBusy(false);
    }
  }

  if (!consumerId) return <EmptyScreen code="P10" title={t('care.consent.nav_title')} />;

  return (
    <section data-screen-code="P10" className="kv-panel kv-stack">
      <h1>{t('care.counter.title', { consumer: consumerName })}</h1>

      {loading ? (
        <Skeleton shape="card" />
      ) : granted || status?.state === 'granted' ? (
        <Alert tone="success" title={t('care.counter.granted_done')} />
      ) : (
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
            <Button type="button" variant="secondary" onClick={() => window.history.back()}>
              {t('care.counter.cancel')}
            </Button>
            {requestId ? (
              <Button type="button" disabled={busy || code.length !== 6} onClick={() => void confirmOtp()} data-testid="btn-confirm-otp">
                {t('care.counter.confirm')}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}

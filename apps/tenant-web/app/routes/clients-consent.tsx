import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { getConsumerCareConsentStatus, type TenantCareConsentStatus } from '@koovela/sdk/care-notes';
import { Alert, EmptyScreen, Skeleton } from '@koovela/ui-web';
import { useCurrentBusiness } from '../business.ts';
import { CounterOtp } from '../components/care-note/CounterOtp.tsx';

export const meta = () => [{ title: `${t('care.consent.nav_title')} · Koovela` }];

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
  const [granted, setGranted] = useState(false);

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

  if (!consumerId) return <EmptyScreen code="P10" title={t('care.consent.nav_title')} />;

  return (
    <section data-screen-code="P10" className="kv-panel kv-stack">
      <h1>{t('care.counter.title', { consumer: consumerName })}</h1>

      {loading ? (
        <Skeleton shape="card" />
      ) : granted || status?.state === 'granted' ? (
        <Alert tone="success" title={t('care.counter.granted_done')} />
      ) : (
        <CounterOtp
          consumerId={consumerId}
          consumerName={consumerName}
          businessId={business?.business_id}
          onGranted={() => setGranted(true)}
          onCancel={() => window.history.back()}
        />
      )}
    </section>
  );
}

import { useState } from 'react';
import { t } from '@koovela/i18n';
import { requestCareConsent } from '@koovela/sdk/care-notes';
import { Alert, Button } from '@koovela/ui-web';
import { problemDetail } from '../../business.ts';
import { CounterOtp } from './CounterOtp.tsx';

export interface ConsentRequestProps {
  readonly consumerId: string;
  readonly consumerName: string;
  readonly businessId?: string | undefined;
  readonly onGranted: () => void;
}

/** KD2 sem permissão: pede pelo celular do cliente ou por código (Figma 213:2060; REQ-ANO-002/003). */
export function ConsentRequest({ consumerId, consumerName, businessId, onGranted }: ConsentRequestProps) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [useCode, setUseCode] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    const r = await requestCareConsent({ consumer_id: consumerId, ...(businessId ? { business_id: businessId } : {}), channel: 'notice_link' }).catch(() => undefined);
    setBusy(false);
    if (r?.status === 202) setSent(true);
    else setError(problemDetail(r?.data, t('care_notes.ask_error')));
  }

  return (
    <div className="kv-stack" data-testid="care-consent-request">
      <Alert tone="warning" title={t('care_notes.no_consent_title', { name: consumerName })}>
        {t('care_notes.no_consent_body')}
      </Alert>
      {useCode ? (
        <CounterOtp consumerId={consumerId} consumerName={consumerName} businessId={businessId} onGranted={onGranted} onCancel={() => setUseCode(false)} />
      ) : (
        <>
          <p className="kv-muted">{t('care_notes.ask_body', { name: consumerName })}</p>
          {sent ? <Alert tone="success" title={t('care_notes.ask_sent', { name: consumerName })} /> : null}
          {error ? <Alert tone="error" title={error} /> : null}
          <Button type="button" disabled={busy || sent} onClick={() => void send()} data-testid="care-consent-send">
            {t('care_notes.ask_send', { name: consumerName })}
          </Button>
          <Button type="button" variant="secondary" onClick={() => setUseCode(true)} data-testid="care-consent-code">
            {t('care_notes.ask_code', { name: consumerName })}
          </Button>
          <p className="kv-muted">{t('care_notes.ask_own')}</p>
        </>
      )}
    </div>
  );
}

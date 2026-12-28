import { useId, useState, type FormEvent } from 'react';
import { t } from '@koovela/i18n';
import { stepUp } from '@koovela/sdk/identity';
import { Alert, Button, OtpField } from '@koovela/ui-web';
import { problemDetail } from '../business.ts';

export const needsStepUp = (r: { readonly status: number; readonly data?: unknown }): boolean =>
  r.status === 403 && (r.data as { code?: string } | undefined)?.code === 'identity.step_up_required';

/** Segundo fator pedido pela API para uma ação sensível: confirma o código e repete a ação. */
export function StepUp({ onConfirmed }: { readonly onConfirmed: () => Promise<void> }) {
  const id = useId();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function confirm(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await stepUp({ method: 'totp', code });
      if (r.status === 200) await onConfirmed();
      else setError(problemDetail(r.data, t('step_up.invalid')));
    } catch {
      setError(t('step_up.invalid'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="kv-panel kv-stack" data-testid="step-up" onSubmit={(e) => void confirm(e)} noValidate>
      <Alert tone="info" title={t('step_up.title')}>
        {t('step_up.hint')}
      </Alert>
      {error ? <Alert tone="error" title={error} /> : null}
      <div className="kv-field">
        <label htmlFor={id}>{t('step_up.code')}</label>
        <OtpField id={id} value={code} onChange={setCode} />
      </div>
      <Button type="submit" loading={busy} disabled={busy || code.length !== 6}>
        {t('step_up.submit')}
      </Button>
    </form>
  );
}

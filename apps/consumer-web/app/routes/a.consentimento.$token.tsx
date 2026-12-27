import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { t } from '@koovela/i18n';
import { decideCareConsentByLink, getCareConsentLink, type CareConsentLinkView } from '@koovela/sdk/care-notes';
import { Alert, Button, Icon, Logo, Skeleton } from '@koovela/ui-web';

export const meta = () => [{ title: `${t('care.consent.nav_title')} · Koovela` }];

const SUMMARY_ROWS = [
  { icon: 'file', titleKey: 'care.consent.what_title', bodyKey: 'care.consent.what_body' },
  { icon: 'eye', titleKey: 'care.consent.who_title', bodyKey: 'care.consent.who_body' },
  { icon: 'clock', titleKey: 'care.consent.how_long_title', bodyKey: 'care.consent.how_long_body' },
  { icon: 'lock', titleKey: 'care.consent.control_title', bodyKey: 'care.consent.control_body' },
] as const;

/**
 * W31 · Pedido de consentimento pelo link de uso único sem login (spec 020 US1, D73; Figma 211:1868).
 */
export default function CareConsentLinkWeb() {
  const { token = '' } = useParams<{ token: string }>();
  const [data, setData] = useState<CareConsentLinkView | null>(null);
  const [loading, setLoading] = useState(true);
  const [showFull, setShowFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<'granted' | 'refused' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await getCareConsentLink(token);
      if (r.status === 200) setData(r.data);
      else setData(null);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (token) void load();
    else setLoading(false);
  }, [load, token]);

  async function handleDecision(decision: 'grant' | 'refuse') {
    if (!data) return;
    setBusy(true);
    setError(null);
    try {
      const r = await decideCareConsentByLink(token, { decision, text_version: data.text_version });
      if (r.status === 200) setOutcome(decision === 'grant' ? 'granted' : 'refused');
      else setError(t('care.consent.error'));
    } catch {
      setError(t('care.consent.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="kv-topbar">
        <p className="kv-brand">
          <Logo variant="positive" />
        </p>
      </header>
      <main data-screen-code="W31" className="kv-form-page">
        {loading ? (
          <Skeleton shape="card" />
        ) : outcome ? (
          <section className="kv-panel kv-stack" data-testid={`consent-outcome-${outcome}`}>
            <Alert
              tone={outcome === 'granted' ? 'success' : 'info'}
              title={t(outcome === 'granted' ? 'care.consent.granted_title' : 'care.consent.refused_title')}
            >
              {t(outcome === 'granted' ? 'care.consent.granted_body' : 'care.consent.refused_body', {
                business: data?.business_name ?? '',
              })}
            </Alert>
            <Link to="/perfil/anotacoes" className="kv-auth-link">
              {t('care.consent.profile_link')}
            </Link>
          </section>
        ) : !data ? (
          <section className="kv-panel kv-stack" data-testid="consent-link-invalid">
            <Alert tone="warning" title={t('care.consent.link_invalid_title')}>
              {t('care.consent.link_invalid_body')}
            </Alert>
            <Link to="/perfil/anotacoes" className="kv-auth-link">
              {t('care.consent.profile_link')}
            </Link>
          </section>
        ) : (
          <section className="kv-panel kv-stack">
            <h1>{t('care.consent.question_title', { business: data.business_name })}</h1>
            <ul className="kv-plain kv-stack">
              {SUMMARY_ROWS.map((row) => (
                <li key={row.titleKey} className="kv-row">
                  <Icon name={row.icon} />
                  <div className="kv-stack">
                    <strong>{t(row.titleKey)}</strong>
                    <p className="kv-muted">{t(row.bodyKey)}</p>
                  </div>
                </li>
              ))}
            </ul>

            <div>
              <Button type="button" variant="ghost" onClick={() => setShowFull((v) => !v)} data-testid="toggle-full-text">
                {t(showFull ? 'care.consent.hide_full_text' : 'care.consent.read_full_text')}
              </Button>
            </div>

            {showFull ? (
              <div className="kv-panel kv-stack" data-testid="full-consent-text">
                <p className="kv-preline">{data.consent_text}</p>
              </div>
            ) : null}

            {error ? <Alert tone="error" title={error} /> : null}

            <div className="kv-form-actions">
              <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={() => void handleDecision('refuse')} data-testid="btn-refuse">
                {t('care.consent.refuse')}
              </Button>
              <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={() => void handleDecision('grant')} data-testid="btn-grant">
                {t('care.consent.grant')}
              </Button>
            </div>
          </section>
        )}
      </main>
    </>
  );
}

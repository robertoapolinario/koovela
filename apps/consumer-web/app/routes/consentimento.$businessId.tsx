import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { decideCareConsent, listMyCareConsents, type CareConsentItem } from '@koovela/sdk/care-notes';
import { Alert, Button, EmptyScreen, Icon, Skeleton } from '@koovela/ui-web';

export const meta = () => [{ title: `${t('care.consent.nav_title')} · Koovela` }];

const SUMMARY_ROWS = [
  { icon: 'file', titleKey: 'care.consent.what_title', bodyKey: 'care.consent.what_body' },
  { icon: 'eye', titleKey: 'care.consent.who_title', bodyKey: 'care.consent.who_body' },
  { icon: 'clock', titleKey: 'care.consent.how_long_title', bodyKey: 'care.consent.how_long_body' },
  { icon: 'lock', titleKey: 'care.consent.control_title', bodyKey: 'care.consent.control_body' },
] as const;

/** W31 · Pedido de consentimento autenticado na web (spec 020 US1, Figma 211:1868). */
export default function CareConsentAuthenticatedWeb() {
  return useFlag('engagement.care_notes') ? <CareConsentBody /> : <EmptyScreen code="W31" title={t('care.consent.nav_title')} />;
}

function CareConsentBody() {
  const { businessId = '' } = useParams<{ businessId: string }>();
  const [item, setItem] = useState<CareConsentItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [showFull, setShowFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<'granted' | 'refused' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await listMyCareConsents();
      if (r.status === 200) setItem(r.data.items.find((x) => x.business_id === businessId) ?? null);
      else setItem(null);
    } catch {
      setItem(null);
    } finally {
      setLoading(false);
    }
  }, [businessId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(decision: 'grant' | 'refuse') {
    if (!item) return;
    setBusy(true);
    setError(null);
    try {
      const r = await decideCareConsent(businessId, { decision, text_version: item.text_version, channel: 'web' });
      if (r.status === 200) setOutcome(decision === 'grant' ? 'granted' : 'refused');
      else setError(t('care.consent.error'));
    } catch {
      setError(t('care.consent.error'));
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <Skeleton shape="card" />;
  if (!item && !outcome) return <EmptyScreen code="W31" title={t('care.consent.nav_title')} />;

  return (
    <section data-screen-code="W31" className="kv-panel kv-stack">
      {outcome ? (
        <div className="kv-stack" data-testid={`consent-outcome-${outcome}`}>
          <Alert
            tone={outcome === 'granted' ? 'success' : 'info'}
            title={t(outcome === 'granted' ? 'care.consent.granted_title' : 'care.consent.refused_title')}
          >
            {t(outcome === 'granted' ? 'care.consent.granted_body' : 'care.consent.refused_body', {
              business: item?.business_name ?? '',
            })}
          </Alert>
          <Link to="/perfil/anotacoes" className="kv-auth-link">
            {t('care.consent.profile_link')}
          </Link>
        </div>
      ) : item ? (
        <>
          <h1>{t('care.consent.question_title', { business: item.business_name })}</h1>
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
              <p className="kv-preline">{item.consent_text}</p>
            </div>
          ) : null}

          {error ? <Alert tone="error" title={error} /> : null}

          <div className="kv-form-actions">
            <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={() => void decide('refuse')} data-testid="btn-refuse">
              {t('care.consent.refuse')}
            </Button>
            <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={() => void decide('grant')} data-testid="btn-grant">
              {t('care.consent.grant')}
            </Button>
          </div>
        </>
      ) : null}
    </section>
  );
}

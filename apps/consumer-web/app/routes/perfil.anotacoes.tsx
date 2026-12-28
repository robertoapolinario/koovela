import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { decideCareConsent, listMyCareConsents, type CareConsentItem } from '@koovela/sdk/care-notes';
import { Alert, Button, EmptyScreen, Skeleton } from '@koovela/ui-web';

export const meta = () => [{ title: `${t('care.consent.manage_title')} · Koovela` }];

const fmtDate = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso)) : '';

function describeState(item: CareConsentItem) {
  switch (item.state) {
    case 'granted':
      return {
        label: t('care.consent.status_granted'),
        sub: item.requires_reconsent ? t('care.consent.reconsent_banner') : t('care.consent.state_granted_at', { date: fmtDate(item.granted_at) }),
        status: item.requires_reconsent ? 'pending' : 'confirmed',
      };
    case 'requested':
      return { label: t('care.consent.status_requested'), sub: t('care.consent.state_waiting'), status: 'pending' };
    case 'revoked':
      return { label: t('care.consent.status_revoked'), sub: t('care.consent.state_revoked'), status: 'cancelled' };
    case 'no_answer':
      return { label: t('care.consent.status_no_answer'), sub: t('care.consent.state_no_answer'), status: 'cancelled' };
    default:
      return { label: t('care.consent.status_refused'), sub: t('care.consent.state_refused'), status: 'cancelled' };
  }
}

/** W32 · Perfil › Anotações sobre mim (spec 020 US1, Figma 211:2141). */
export default function CareConsentsProfileWeb() {
  return useFlag('engagement.care_notes') ? <CareConsentsBody /> : <EmptyScreen code="W32" title={t('care.consent.manage_title')} />;
}

function CareConsentsBody() {
  const [items, setItems] = useState<CareConsentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await listMyCareConsents();
      if (r.status === 200) setItems(r.data.items);
      else setItems([]);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(item: CareConsentItem, decision: 'grant' | 'revoke') {
    setBusyId(item.business_id);
    setNotice(null);
    setError(null);
    try {
      const r = await decideCareConsent(item.business_id, { decision, text_version: item.text_version, channel: 'web' });
      if (r.status === 200) {
        setNotice(decision === 'revoke' ? t('care.consent.revoked_body', { business: item.business_name }) : t('care.consent.granted_body', { business: item.business_name }));
        await load();
      } else {
        setError(t('care.consent.error'));
      }
    } catch {
      setError(t('care.consent.error'));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section data-screen-code="W32" className="kv-stack">
      <div className="kv-stack">
        <h1>{t('care.consent.manage_title')}</h1>
        <p className="kv-muted">{t('care.consent.manage_subtitle')}</p>
      </div>

      {notice ? <Alert tone="success" title={notice} /> : null}
      {error ? <Alert tone="error" title={error} /> : null}

      {loading ? (
        <Skeleton shape="card" />
      ) : items.length === 0 ? (
        <div className="kv-panel">
          <p className="kv-muted">{t('care.consent.manage_empty')}</p>
        </div>
      ) : (
        <ul className="kv-plain kv-stack">
          {items.map((item) => {
            const st = describeState(item);
            const active = item.state === 'granted' && !item.requires_reconsent;
            const busy = busyId === item.business_id;
            const isExpanded = expandedId === item.business_id;
            return (
              <li key={item.business_id} className="kv-panel kv-stack" data-testid={`consent-card-${item.business_id}`}>
                <div className="kv-row">
                  <div className="kv-stack">
                    <strong>{item.business_name}</strong>
                    <p className="kv-muted">{st.sub}</p>
                  </div>
                  <span className="kv-status" data-status={st.status}>
                    {st.label}
                  </span>
                </div>

                {isExpanded ? (
                  <p className="kv-muted kv-preline" data-testid={`consent-text-${item.business_id}`}>
                    {item.consent_text}
                  </p>
                ) : null}

                <div className="kv-form-actions">
                  {active ? (
                    <Link to={`/historico/anotacoes?business_id=${item.business_id}`} className="kv-button" data-variant="secondary" data-testid={`notes-${item.business_id}`}>
                      {t('care.consent.view_notes')}
                    </Link>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setExpandedId(isExpanded ? null : item.business_id)}
                    data-testid={`toggle-text-${item.business_id}`}
                  >
                    {t(isExpanded ? 'care.consent.hide_full_text' : 'care.consent.read_full_text')}
                  </Button>
                  {active ? (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void decide(item, 'revoke')}
                      data-testid={`revoke-${item.business_id}`}
                    >
                      {t('care.consent.revoke_action')}
                    </Button>
                  ) : item.state === 'requested' ? (
                    <Link to={`/consentimento/${item.business_id}`} className="kv-button" data-variant="secondary" data-testid={`respond-${item.business_id}`}>
                      {t('care.consent.respond_action')}
                    </Link>
                  ) : (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void decide(item, 'grant')}
                      data-testid={`grant-${item.business_id}`}
                    >
                      {t('care.consent.grant_action')}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

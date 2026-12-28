import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { getCareSettings, setCareSettings, type CareSettingsView } from '@koovela/sdk/care-notes';
import { Alert, EmptyScreen, Skeleton, Switch } from '@koovela/ui-web';
import { problemDetail, useCurrentBusiness } from '../business.ts';
import { SettingsTabs } from '../components/SettingsTabs.tsx';

export const meta = () => [{ title: `${t('care.tab_title')} · Koovela` }];

/** P26 · Configurações › Anotações (spec 020 US1, D73; Figma 214:11453). */
export default function SettingsCareNotesRoute() {
  return useFlag('engagement.care_notes') ? <SettingsCareNotes /> : <EmptyScreen code="P26" title={t('care.tab_title')} />;
}

function SettingsCareNotes() {
  const { business } = useCurrentBusiness();
  const [settings, setSettingsState] = useState<CareSettingsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await getCareSettings(business ? { business_id: business.business_id } : undefined);
      if (r.status === 200) setSettingsState(r.data);
      else setError(problemDetail(r.data, t('business.loading')));
    } catch {
      setError(t('business.loading'));
    } finally {
      setLoading(false);
    }
  }, [business]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleEnabled(next: boolean) {
    if (!settings) return;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const r = await setCareSettings({ business_id: settings.business_id, notes_enabled: next });
      if (r.status === 200) {
        setSettingsState((prev) => (prev ? { ...prev, notes_enabled: r.data.notes_enabled } : prev));
        setNotice(t('care.settings.saved'));
      } else {
        setError(problemDetail(r.data, t('care.consent.error')));
      }
    } catch {
      setError(t('care.consent.error'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section data-screen-code="P26" className="kv-stack">
      <SettingsTabs />

      {loading ? (
        <Skeleton shape="card" />
      ) : settings ? (
        <div className="kv-grid-2">
          <div className="kv-panel kv-stack">
            <div className="kv-row">
              <div className="kv-stack">
                <strong>{t('care.settings.toggle_label')}</strong>
                <p className="kv-muted">{t('care.settings.toggle_hint')}</p>
              </div>
              <Switch
                checked={settings.notes_enabled}
                disabled={saving || !settings.can_enable_notes}
                label={t('care.settings.toggle_label')}
                onCheckedChange={(v) => void toggleEnabled(v)}
                data-testid="toggle-notes-enabled"
              />
            </div>

            {!settings.has_document ? (
              <Alert tone="warning" title={t('care.settings.missing_doc_title')}>
                <div className="kv-stack">
                  <p>{settings.missing_document_reason}</p>
                  <Link to="/settings/client-profile" className="kv-auth-link" data-testid="link-complete-doc">
                    {t('care.settings.missing_doc_link')}
                  </Link>
                </div>
              </Alert>
            ) : null}

            <Alert tone="info" title={t('care.settings.alert_record_title')}>
              {t('care.settings.alert_record_body')}
            </Alert>

            {notice ? <Alert tone="success" title={notice} /> : null}
            {error ? <Alert tone="error" title={error} /> : null}
          </div>

          <div className="kv-panel kv-stack">
            <h2>{t('care.settings.who_title')}</h2>
            <div className="kv-stack">
              <strong>{t('care.settings.who_always_title')}</strong>
              <p className="kv-muted">{t('care.settings.who_always_body')}</p>
            </div>
            <div className="kv-stack">
              <strong>{t('care.settings.who_never_title')}</strong>
              <p className="kv-muted">{t('care.settings.who_never_body')}</p>
            </div>
            <p className="kv-muted">{t('care.settings.who_audit_note')}</p>
            <Link to="/team" className="kv-auth-link" data-testid="link-manager-care-grant">
              {t('care.settings.manager_grant_link', { defaultValue: 'Gerenciar liberação do Gerente em Equipe' })}
            </Link>
          </div>
        </div>
      ) : (
        <Alert tone="error" title={error ?? t('care.consent.error')} />
      )}
    </section>
  );
}

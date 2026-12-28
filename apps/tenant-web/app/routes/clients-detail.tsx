import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { t } from '@koovela/i18n';
import { getConsumerRecord, updateConsumerProfile, type ConsumerRecordView } from '@koovela/sdk/care-notes';
import { Alert, Button, Skeleton } from '@koovela/ui-web';
import { useCurrentBusiness } from '../business.ts';
import { CareAlertBanner } from '../components/CareAlertBanner.tsx';

export const meta = () => [{ title: `${t('records.title')} · Koovela` }];

/**
 * P09 · Ficha do consumidor no painel (spec 020 US5, T033; REQ-ANO-041/042).
 * Exibe blocos conforme o papel (sem anotações nem pontos, que aguardam a 015) e link para P10.
 */
export default function ClientDetailRoute() {
  const { consumer_id } = useParams();
  const { business } = useCurrentBusiness();
  const [record, setRecord] = useState<ConsumerRecordView | null>(null);
  const [preferredName, setPreferredName] = useState('');
  const [operationalNote, setOperationalNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!consumer_id) return;
    setLoading(true);
    setError(null);
    try {
      const r = await getConsumerRecord(consumer_id, business ? { business_id: business.business_id } : undefined);
      if (r.status === 200) {
        setRecord(r.data);
        setPreferredName(r.data.preferred_name ?? '');
        setOperationalNote(r.data.operational_note ?? '');
      } else {
        setError(t('care_notes.consumer_error'));
      }
    } finally {
      setLoading(false);
    }
  }, [consumer_id, business]);

  useEffect(() => {
    void load();
  }, [load]);

  async function savePreferences() {
    if (!consumer_id || !record) return;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const r = await updateConsumerProfile(consumer_id, {
        business_id: record.business_id,
        preferred_name: preferredName.trim() || null,
        operational_note: operationalNote.trim() || null,
      });
      if (r.status === 200) {
        setRecord(r.data);
        setNotice(t('care.settings.saved'));
      } else {
        setError(t('care_notes.save_error'));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section data-screen-code="P09" className="kv-stack">
      <div className="kv-row">
        <h1>{record?.display_name ?? consumer_id}</h1>
        <Link to="/clients/consent" className="kv-auth-link">
          {t('records.consent_link')}
        </Link>
      </div>
      {consumer_id ? <CareAlertBanner consumerId={consumer_id} businessId={record?.business_id} flagOnly /> : null}
      {loading ? (
        <Skeleton shape="card" />
      ) : record ? (
        <div className="kv-grid-2">
          <div className="kv-panel kv-stack" data-testid="p09-summary">
            <h2>{t('records.summary_title')}</h2>
            <p className="kv-muted">{t('records.visits_12m', { count: record.summary.visits_12m })}</p>
            <p className="kv-muted">{t('records.no_shows_12m', { count: record.summary.no_shows_12m })}</p>
            <p className="kv-muted">{t('records.active_series', { count: record.summary.active_series })}</p>
            <p className="kv-muted">{t('records.reviews_count', { count: record.summary.reviews_count })}</p>
            {record.summary.spend_12m_cents !== null ? (
              <p className="kv-muted">{t('records.spend_12m', { value: (Number(record.summary.spend_12m_cents) / 100).toFixed(2) })}</p>
            ) : null}
            <p className="kv-muted">{t('records.phone_label', { value: record.phone_masked ?? '—' })}</p>
          </div>
          <div className="kv-panel kv-stack" data-testid="p09-preferences">
            <h2>{t('records.preferences_title')}</h2>
            <Alert tone="warning" title={record.preferences_warning} />
            {notice ? <Alert tone="success" title={notice} /> : null}
            {error ? <Alert tone="error" title={error} /> : null}
            <label className="kv-field">
              <span>{t('records.preferred_name_label')}</span>
              <input className="kv-input" maxLength={120} value={preferredName} onChange={(e) => setPreferredName(e.target.value)} />
            </label>
            <label className="kv-field">
              <span>{t('records.operational_note_label')}</span>
              <textarea className="kv-input" rows={4} maxLength={500} value={operationalNote} onChange={(e) => setOperationalNote(e.target.value)} />
            </label>
            <Button type="button" variant="primary" disabled={saving} onClick={() => void savePreferences()}>
              {t('records.save_preferences')}
            </Button>
          </div>
        </div>
      ) : (
        <Alert tone="error" title={error ?? t('care_notes.consumer_error')} />
      )}
    </section>
  );
}

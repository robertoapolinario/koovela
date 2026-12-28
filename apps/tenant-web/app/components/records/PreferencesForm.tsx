import { useEffect, useState, type FormEvent } from 'react';
import { t } from '@koovela/i18n';
import { updateConsumerProfile, type ConsumerRecordView } from '@koovela/sdk/care-notes';
import { loadTeam } from '@koovela/sdk/names';
import { Alert, Button, Field } from '@koovela/ui-web';
import { problemDetail } from '../../business.ts';

const splitTags = (text: string) => [...new Set(text.split(',').map((s) => s.trim()).filter(Boolean))];

/** Preferências operacionais da ficha (P09, REQ-ANO-042): texto livre fora das anotações, por isso o aviso sobre dado de saúde. */
export function PreferencesForm({ record, onSaved }: { readonly record: ConsumerRecordView; readonly onSaved: (r: ConsumerRecordView) => void }) {
  const [name, setName] = useState(record.preferred_name ?? '');
  const [professional, setProfessional] = useState(record.preferred_professional_id ?? '');
  const [tags, setTags] = useState(record.tags.join(', '));
  const [note, setNote] = useState(record.operational_note ?? '');
  const [team, setTeam] = useState<readonly { professional_id: string; display_name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: 'success' | 'error'; title: string }>();

  useEffect(() => {
    void loadTeam(record.business_id).then(setTeam);
  }, [record.business_id]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setResult(undefined);
    const r = await updateConsumerProfile(record.consumer_id, {
      business_id: record.business_id,
      preferred_name: name.trim() || null,
      preferred_professional_id: professional || null,
      operational_note: note.trim() || null,
      tags: splitTags(tags),
    }).catch(() => undefined);
    setBusy(false);
    if (r?.status !== 200) return setResult({ tone: 'error', title: problemDetail(r?.data, t('records.save_error')) });
    onSaved(r.data);
    setResult({ tone: 'success', title: t('records.saved') });
  }

  return (
    <form className="kv-panel kv-stack" onSubmit={(e) => void save(e)}>
      <h2>{t('records.preferences_title')}</h2>
      <Alert tone="warning" title={t('records.health_warning')} />
      <Field label={t('records.preferred_name_label')} name="preferred_name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      <label className="kv-field">
        <span>{t('records.preferred_professional_label')}</span>
        <select className="kv-select" value={professional} onChange={(e) => setProfessional(e.target.value)}>
          <option value="">{t('records.no_preference')}</option>
          {team.map((p) => (
            <option key={p.professional_id} value={p.professional_id}>
              {p.display_name}
            </option>
          ))}
        </select>
      </label>
      <Field label={t('records.tags_label')} name="tags" value={tags} onChange={(e) => setTags(e.target.value)} />
      <label className="kv-field">
        <span>{t('records.operational_note_label')}</span>
        <textarea className="kv-textarea" rows={4} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {result ? <Alert tone={result.tone} title={result.title} /> : null}
      <Button type="submit" loading={busy} disabled={busy}>
        {t('records.save_preferences')}
      </Button>
    </form>
  );
}

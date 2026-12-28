import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import {
  addAddendum,
  createCareNote,
  editCareNote,
  listCareNoteTemplates,
  listConsumerCareNotes,
  type CareNoteTemplate,
  type CareNoteView,
} from '@koovela/sdk/care-notes';
import { Alert, Button } from '@koovela/ui-web';
import { CareAlertBanner } from '../../components/CareAlertBanner.tsx';

/**
 * KD2 · Anotação do atendimento no painel do colaborador (spec 020 US2, T020; REQ-ANO-011..014).
 */
export default function ProCareNoteWeb() {
  const [params] = useSearchParams();
  const appointmentId = params.get('appointment_id') ?? '';
  const consumerId = params.get('consumer_id') ?? '';
  const businessId = params.get('business_id') ?? '';

  const [templates, setTemplates] = useState<readonly CareNoteTemplate[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [body, setBody] = useState('');
  const [activeNote, setActiveNote] = useState<CareNoteView | null>(null);
  const [addendumBody, setAddendumBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const tr = await listCareNoteTemplates(businessId ? { business_id: businessId } : undefined).catch(() => null);
    if (tr?.status === 200) setTemplates(tr.data.items);
    if (consumerId) {
      const nr = await listConsumerCareNotes(consumerId, businessId ? { business_id: businessId } : undefined).catch(() => null);
      if (nr?.status === 200) {
        const match = nr.data.items.find((n) => n.appointment_id === appointmentId);
        if (match) {
          setActiveNote(match);
          setBody(match.body);
          setTemplateId(match.template_id ?? '');
        }
      }
    }
  }, [appointmentId, consumerId, businessId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    if (!appointmentId || !body.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = activeNote
        ? await editCareNote(activeNote.note_id, { body: body.trim() })
        : await createCareNote(appointmentId, {
            body: body.trim(),
            ...(templateId ? { template_id: templateId } : {}),
          });
      if (res.status === 200 || res.status === 201) {
        setActiveNote(res.data);
        setNotice(t('care_notes.saved'));
      } else {
        const problem = res.data as unknown as { code?: string; detail?: string } | undefined;
        if (problem?.code === 'care.consent_required') setError(t('care_notes.consent_required'));
        else if (problem?.code === 'care.window_closed') setError(t('care_notes.window_closed'));
        else if (problem?.code === 'care.note_closed') setError(t('care_notes.note_closed'));
        else if (problem?.code === 'care.note_exists') setError(t('care_notes.note_exists'));
        else setError(problem?.detail ?? t('care_notes.save_error'));
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitAddendum() {
    if (!activeNote || !addendumBody.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await addAddendum(activeNote.note_id, { body: addendumBody.trim() });
      if (res.status === 201) {
        setAddendumBody('');
        setNotice(t('care_notes.addendum_saved'));
        setActiveNote({ ...activeNote, addenda: [...activeNote.addenda, res.data] });
      } else {
        const problem = res.data as unknown as { detail?: string } | undefined;
        setError(problem?.detail ?? t('care_notes.save_error'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="kv-stack" data-testid="screen-KD2">
      <header className="kv-stack">
        <h1>{t('care_notes.title')}</h1>
        <p className="kv-muted">{t('care_notes.subtitle')}</p>
      </header>
      <Alert tone="info" title={t('care_notes.warning_not_medical_record')} />
      {consumerId ? <CareAlertBanner consumerId={consumerId} businessId={businessId || undefined} /> : null}
      {error ? <Alert tone="error" title={error} /> : null}
      {notice ? <Alert tone="success" title={notice} /> : null}
      {templates.length > 0 && !activeNote ? (
        <label className="kv-field">
          <span>{t('care_notes.template_label')}</span>
          <select className="kv-select" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            <option value="">{t('care_notes.template_none')}</option>
            {templates.map((tpl) => (
              <option key={tpl.template_id} value={tpl.template_id}>
                {tpl.title}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="kv-field">
        <span>{t('care_notes.body_label')}</span>
        <textarea
          className="kv-input"
          rows={6}
          maxLength={5000}
          value={body}
          disabled={busy || activeNote?.state === 'closed'}
          onChange={(e) => setBody(e.target.value)}
          placeholder={t('care_notes.body_placeholder')}
          data-testid="kd2-body-input"
        />
      </label>
      <p className="kv-muted">{t('care_notes.photos_hint')}</p>
      {activeNote?.state !== 'closed' ? (
        <div className="kv-row">
          <Button type="button" variant="primary" disabled={busy || !body.trim()} onClick={() => void save()} data-testid="kd2-save-btn">
            {busy ? t('care_notes.saving') : t('care_notes.save')}
          </Button>
        </div>
      ) : (
        <div className="kv-stack" data-testid="kd2-addendum-section">
          <p className="kv-muted">{t('care_notes.closed_badge')}</p>
          <label className="kv-field">
            <span>{t('care_notes.addendum_label')}</span>
            <textarea
              className="kv-input"
              rows={3}
              maxLength={5000}
              value={addendumBody}
              onChange={(e) => setAddendumBody(e.target.value)}
              placeholder={t('care_notes.addendum_placeholder')}
              data-testid="kd2-addendum-input"
            />
          </label>
          <div className="kv-row">
            <Button type="button" variant="primary" disabled={busy || !addendumBody.trim()} onClick={() => void submitAddendum()}>
              {t('care_notes.addendum_submit')}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

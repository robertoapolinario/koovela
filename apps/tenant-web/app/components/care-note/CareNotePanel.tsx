import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import {
  addAddendum,
  createCareAlert,
  createCareNote,
  createCareNotePhotoUpload,
  editCareNote,
  getConsumerCareConsentStatus,
  listCareNoteTemplates,
  listConsumerCareNotes,
  type CareNoteTemplate,
  type CareNoteView,
  type TenantCareConsentStatus,
} from '@koovela/sdk/care-notes';
import { Alert, Button, Switch } from '@koovela/ui-web';
import { CareAlertBanner } from '../CareAlertBanner.tsx';
import { ConsentRequest } from './ConsentRequest.tsx';
import { PreviousNotes } from './PreviousNotes.tsx';
import { PhotoPicker, type PendingPhoto } from './PhotoPicker.tsx';

const ALERT_MAX = 140;

export interface CareNotePanelProps {
  readonly appointmentId: string;
  readonly consumerId: string;
  readonly consumerName: string;
  readonly businessId?: string | undefined;
}

/**
 * Anotação, fotos, alerta e pedido de permissão da KD2 (Figma 213:1942 e 213:2060; spec 020 US1 a US3).
 */
export function CareNotePanel({ appointmentId, consumerId, consumerName, businessId }: CareNotePanelProps) {
  const [consent, setConsent] = useState<TenantCareConsentStatus | null>(null);
  const [photos, setPhotos] = useState<readonly PendingPhoto[]>([]);
  const [alertOn, setAlertOn] = useState(false);
  const [alertBody, setAlertBody] = useState('');
  const [alertsVersion, setAlertsVersion] = useState(0);
  const [templates, setTemplates] = useState<readonly CareNoteTemplate[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [body, setBody] = useState('');
  const [previous, setPrevious] = useState<readonly CareNoteView[]>([]);
  const [activeNote, setActiveNote] = useState<CareNoteView | null>(null);
  const [addendumBody, setAddendumBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const tr = await listCareNoteTemplates(businessId ? { business_id: businessId } : undefined).catch(() => null);
    if (tr?.status === 200) setTemplates(tr.data.items);
    if (consumerId) {
      const cr = await getConsumerCareConsentStatus({ consumer_id: consumerId, ...(businessId ? { business_id: businessId } : {}) }).catch(() => null);
      if (cr?.status === 200) setConsent(cr.data);
      const nr = await listConsumerCareNotes(consumerId, businessId ? { business_id: businessId } : undefined).catch(() => null);
      if (nr?.status === 200) {
        setPrevious(nr.data.items.filter((n) => n.appointment_id !== appointmentId));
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

  /** Sobe as fotos que faltam e guarda os ids: salvar de novo não repete as que já subiram. */
  async function uploadPhotos(): Promise<string[] | null> {
    let current = photos;
    for (const p of photos) {
      if (p.photoId) continue;
      const r = await createCareNotePhotoUpload(appointmentId, { content_base64: p.base64, content_type: p.contentType }).catch(() => undefined);
      if (r?.status !== 201) return null;
      const photoId = r.data.photo_id;
      current = current.map((x) => (x.key === p.key ? { ...x, photoId } : x));
      setPhotos(current);
    }
    return current.flatMap((p) => (p.photoId ? [p.photoId] : []));
  }

  async function saveAlert(): Promise<boolean> {
    const text = alertBody.trim();
    if (!alertOn || !text || !consumerId) return true;
    const r = await createCareAlert(consumerId, { body: text, ...(businessId ? { business_id: businessId } : {}) }).catch(() => undefined);
    if (r?.status !== 201) return false;
    setAlertOn(false);
    setAlertBody('');
    setAlertsVersion((v) => v + 1);
    return true;
  }

  async function save() {
    if (!appointmentId || !body.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const photoIds = activeNote ? [] : await uploadPhotos();
      if (!photoIds) return setError(t('care_notes.photo_error'));
      const res = activeNote
        ? await editCareNote(activeNote.note_id, { body: body.trim() })
        : await createCareNote(appointmentId, {
            body: body.trim(),
            ...(templateId ? { template_id: templateId } : {}),
            ...(photoIds.length > 0 ? { photo_upload_ids: photoIds } : {}),
          });
      if (res.status === 200 || res.status === 201) {
        setActiveNote(res.data);
        setPhotos([]);
        if (await saveAlert()) setNotice(t('care_notes.saved'));
        else setError(t('care_alerts.partial'));
      } else {
        const problem = res.data as unknown as { code?: string; detail?: string } | undefined;
        if (problem?.code === 'care.consent_required') setError(t('care_notes.consent_required'));
        else if (problem?.code === 'care.window_closed') setError(t('care_notes.window_closed'));
        else if (problem?.code === 'care.note_closed') setError(t('care_notes.note_closed'));
        else if (problem?.code === 'care.note_exists') setError(t('care_notes.note_exists'));
        else setError(problem?.detail ?? t('care_notes.save_error'));
      }
    } catch {
      setError(t('care_notes.save_error'));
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

  const alertBanner = consumerId ? <CareAlertBanner key={alertsVersion} consumerId={consumerId} businessId={businessId} showDate /> : null;
  if (consent?.notes_enabled === false) return <p className="kv-muted">{t('care_notes.disabled')}</p>;
  // `state` nulo é "nunca pedido"; a resposta ausente não esconde o formulário, e o servidor continua recusando.
  if (consent && consent.state !== undefined && consent.state !== 'granted' && !activeNote) {
    return (
      <div className="kv-stack">
        {alertBanner}
        <ConsentRequest consumerId={consumerId} consumerName={consumerName} businessId={businessId} onGranted={() => void load()} />
        <PreviousNotes notes={previous} />
      </div>
    );
  }

  return (
    <div className="kv-stack">
      <Alert tone="info" title={t('care_notes.client_can_read', { name: consumerName })}>
        {t('care_notes.warning_not_medical_record')}
      </Alert>
      {alertBanner}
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
      {activeNote ? (
        <p className="kv-muted">{t('care_notes.photo_count', { n: activeNote.photos.length })}</p>
      ) : (
        <PhotoPicker photos={photos} disabled={busy} onChange={setPhotos} />
      )}
      {activeNote?.state !== 'closed' && consumerId ? (
        <div className="kv-stack">
          <div className="kv-row">
            <div>
              <strong>{t('care_alerts.toggle_title')}</strong>
              <p className="kv-muted">{t('care_alerts.toggle_hint')}</p>
            </div>
            <Switch checked={alertOn} onCheckedChange={setAlertOn} label={t('care_alerts.toggle_title')} disabled={busy} data-testid="kd2-alert-toggle" />
          </div>
          {alertOn ? (
            <label className="kv-field">
              <span>{t('care_alerts.field_label')}</span>
              <input
                className="kv-input"
                maxLength={ALERT_MAX}
                value={alertBody}
                disabled={busy}
                onChange={(e) => setAlertBody(e.target.value)}
                placeholder={t('care_alerts.input_placeholder')}
                data-testid="kd2-alert-input"
              />
            </label>
          ) : null}
        </div>
      ) : null}
      {activeNote?.state !== 'closed' ? (
        <div className="kv-row">
          <Button type="button" variant="primary" disabled={busy || !body.trim() || (alertOn && !alertBody.trim())} onClick={() => void save()} data-testid="kd2-save-btn">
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
      <PreviousNotes notes={previous} />
    </div>
  );
}

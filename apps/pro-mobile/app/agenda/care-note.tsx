import { tokens } from '@koovela/design-tokens';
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
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CareAlertBanner } from '../../src/care-notes/care-alert-banner';
import { ConsentRequest } from '../../src/care-notes/consent-request';
import { MAX_PHOTOS, pickPhotos, type PendingPhoto } from '../../src/care-notes/photos';

const c = tokens.color;
const ALERT_MAX = 140;

/**
 * K02 · Anotação do atendimento no app do colaborador (spec 020 US2, T020; REQ-ANO-011..014).
 * Exibe aviso fixo de que a anotação não substitui o prontuário.
 */
export default function ProCareNoteScreen() {
  const { appointment_id, consumer_id, consumer_name, business_id } = useLocalSearchParams<{
    appointment_id: string;
    consumer_id?: string;
    consumer_name?: string;
    business_id?: string;
  }>();
  const name = consumer_name ? String(consumer_name) : t('appointments.client_fallback');
  const [consent, setConsent] = useState<TenantCareConsentStatus | null>(null);
  const [photos, setPhotos] = useState<readonly PendingPhoto[]>([]);
  const [alertOn, setAlertOn] = useState(false);
  const [alertBody, setAlertBody] = useState('');
  const [alertsVersion, setAlertsVersion] = useState(0);
  const [templates, setTemplates] = useState<readonly CareNoteTemplate[]>([]);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [notes, setNotes] = useState<readonly CareNoteView[]>([]);
  const [activeNote, setActiveNote] = useState<CareNoteView | null>(null);
  const [addendumBody, setAddendumBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const tr = await listCareNoteTemplates(business_id ? { business_id: String(business_id) } : undefined).catch(() => null);
    if (tr?.status === 200) setTemplates(tr.data.items);
    if (consumer_id) {
      const cr = await getConsumerCareConsentStatus({ consumer_id: String(consumer_id), ...(business_id ? { business_id: String(business_id) } : {}) }).catch(() => null);
      if (cr?.status === 200) setConsent(cr.data);
      const nr = await listConsumerCareNotes(String(consumer_id), business_id ? { business_id: String(business_id) } : undefined).catch(() => null);
      if (nr?.status === 200) {
        setNotes(nr.data.items);
        const match = nr.data.items.find((n) => n.appointment_id === String(appointment_id));
        if (match) {
          setActiveNote(match);
          setBody(match.body);
          setTemplateId(match.template_id ?? null);
        }
      }
    }
  }, [appointment_id, consumer_id, business_id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function addPhotos() {
    setError(null);
    const r = await pickPhotos(MAX_PHOTOS - photos.length).catch(() => ({ photos: [], rejected: true }));
    setPhotos([...photos, ...r.photos.filter((p) => !photos.some((x) => x.key === p.key))]);
    if (r.rejected) setError(t('care_notes.photo_too_big'));
  }

  /** Sobe as fotos que faltam e guarda os ids: salvar de novo não repete as que já subiram. */
  async function uploadPhotos(): Promise<string[] | null> {
    let current = photos;
    for (const p of photos) {
      if (p.photoId) continue;
      const r = await createCareNotePhotoUpload(String(appointment_id), { content_base64: p.base64, content_type: p.contentType }).catch(() => undefined);
      if (r?.status !== 201) return null;
      const photoId = r.data.photo_id;
      current = current.map((x) => (x.key === p.key ? { ...x, photoId } : x));
      setPhotos(current);
    }
    return current.flatMap((p) => (p.photoId ? [p.photoId] : []));
  }

  async function saveAlert(): Promise<boolean> {
    const text = alertBody.trim();
    if (!alertOn || !text || !consumer_id) return true;
    const r = await createCareAlert(String(consumer_id), { body: text, ...(business_id ? { business_id: String(business_id) } : {}) }).catch(() => undefined);
    if (r?.status !== 201) return false;
    setAlertOn(false);
    setAlertBody('');
    setAlertsVersion((v) => v + 1);
    return true;
  }

  async function save() {
    if (!appointment_id || !body.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const photoIds = activeNote ? [] : await uploadPhotos();
      if (!photoIds) return setError(t('care_notes.photo_error'));
      const res = activeNote
        ? await editCareNote(activeNote.note_id, { body: body.trim() })
        : await createCareNote(String(appointment_id), {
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

  // `state` nulo é "nunca pedido"; a resposta ausente não esconde o formulário, e o servidor continua recusando.
  const needsConsent = Boolean(consent) && consent?.state !== undefined && consent.state !== 'granted' && !activeNote;
  const alertBanner = consumer_id ? <CareAlertBanner key={alertsVersion} consumerId={String(consumer_id)} businessId={business_id ? String(business_id) : undefined} /> : null;
  const backBtn = (
    <Pressable accessibilityRole="button" style={s.secondaryBtn} onPress={() => router.back()}>
      <Text style={s.text}>{t('care_notes.back')}</Text>
    </Pressable>
  );

  if (consent?.notes_enabled === false || needsConsent) {
    return (
      <SafeAreaView style={s.page} testID="screen-K02">
        <ScrollView contentContainerStyle={s.content}>
          <Text accessibilityRole="header" style={s.title}>
            {t('care_notes.title')}
          </Text>
          {consent?.notes_enabled === false ? (
            <Text style={s.muted}>{t('care_notes.disabled')}</Text>
          ) : (
            <>
              {alertBanner}
              <ConsentRequest consumerId={String(consumer_id)} consumerName={name} businessId={business_id ? String(business_id) : undefined} onGranted={() => void load()} />
            </>
          )}
          {backBtn}
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.page} testID="screen-K02">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('care_notes.title')}
        </Text>
        <View style={s.warningBox} testID="k02-warning">
          <Text style={s.warningText}>{t('care_notes.warning_not_medical_record')}</Text>
        </View>
        <Text style={s.muted}>{t('care_notes.client_can_read', { name })}</Text>
        {alertBanner}
        {templates.length > 0 && !activeNote ? (
          <View style={s.group}>
            <Text style={s.label}>{t('care_notes.template_label')}</Text>
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ selected: templateId === null }}
              style={[s.option, templateId === null ? s.optionOn : null]}
              onPress={() => setTemplateId(null)}
            >
              <Text style={s.text}>{t('care_notes.template_none')}</Text>
            </Pressable>
            {templates.map((tpl) => (
              <Pressable
                key={tpl.template_id}
                accessibilityRole="radio"
                accessibilityState={{ selected: templateId === tpl.template_id }}
                style={[s.option, templateId === tpl.template_id ? s.optionOn : null]}
                onPress={() => setTemplateId(tpl.template_id)}
                testID={`k02-template-${tpl.template_id}`}
              >
                <Text style={s.text}>{tpl.title}</Text>
                <Text style={s.muted}>{tpl.body_hint}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <View style={s.group}>
          <Text style={s.label}>{t('care_notes.body_label')}</Text>
          <TextInput
            accessibilityLabel={t('care_notes.body_label')}
            multiline
            maxLength={5000}
            editable={!busy && activeNote?.state !== 'closed'}
            value={body}
            onChangeText={setBody}
            placeholder={t('care_notes.body_placeholder')}
            placeholderTextColor={c.text.secondary}
            style={s.input}
            testID="k02-body-input"
          />
        </View>
        <View style={s.group}>
          {activeNote ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: busy || photos.length >= MAX_PHOTOS }}
              disabled={busy || photos.length >= MAX_PHOTOS}
              onPress={() => void addPhotos()}
              style={s.secondaryBtn}
              testID="k02-photo-add"
            >
              <Text style={s.text}>{t('care_notes.photo_add')}</Text>
            </Pressable>
          )}
          <Text style={s.muted} testID="k02-photo-count">
            {t('care_notes.photo_count', { n: activeNote ? activeNote.photos.length : photos.length })}
          </Text>
          {photos.map((p, i) => (
            <Pressable
              key={p.key}
              accessibilityRole="button"
              disabled={busy || Boolean(p.photoId)}
              onPress={() => setPhotos(photos.filter((x) => x.key !== p.key))}
              style={s.secondaryBtn}
            >
              <Text style={s.text}>{t('care_notes.photo_remove', { n: i + 1 })}</Text>
            </Pressable>
          ))}
          <Text style={s.muted}>{t('care_notes.photos_hint')}</Text>
        </View>
        {activeNote?.state !== 'closed' && consumer_id ? (
          <View style={s.card}>
            <View style={s.row}>
              <View style={s.grow}>
                <Text style={s.label}>{t('care_alerts.toggle_title')}</Text>
                <Text style={s.muted}>{t('care_alerts.toggle_hint')}</Text>
              </View>
              <Switch accessibilityLabel={t('care_alerts.toggle_title')} value={alertOn} onValueChange={setAlertOn} disabled={busy} testID="k02-alert-toggle" />
            </View>
            {alertOn ? (
              <>
                <Text style={s.muted}>{t('care_alerts.field_label')}</Text>
                <TextInput
                  accessibilityLabel={t('care_alerts.field_label')}
                  maxLength={ALERT_MAX}
                  editable={!busy}
                  value={alertBody}
                  onChangeText={setAlertBody}
                  placeholder={t('care_alerts.input_placeholder')}
                  placeholderTextColor={c.text.secondary}
                  style={s.alertInput}
                  testID="k02-alert-input"
                />
              </>
            ) : null}
          </View>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={s.errorText} testID="k02-error">
            {error}
          </Text>
        ) : null}
        {notice ? (
          <Text accessibilityRole="status" style={s.successText} testID="k02-notice">
            {notice}
          </Text>
        ) : null}
        {activeNote?.state !== 'closed' ? (
          <Pressable
            accessibilityRole="button"
            disabled={busy || !body.trim() || (alertOn && !alertBody.trim())}
            onPress={() => void save()}
            style={s.primaryBtn}
            testID="k02-save-btn"
          >
            <Text style={s.primaryText}>{busy ? t('care_notes.saving') : t('care_notes.save')}</Text>
          </Pressable>
        ) : (
          <View style={s.group} testID="k02-addendum-section">
            <Text style={s.muted}>{t('care_notes.closed_badge')}</Text>
            <TextInput
              accessibilityLabel={t('care_notes.addendum_label')}
              multiline
              maxLength={5000}
              value={addendumBody}
              onChangeText={setAddendumBody}
              placeholder={t('care_notes.addendum_placeholder')}
              placeholderTextColor={c.text.secondary}
              style={s.input}
              testID="k02-addendum-input"
            />
            <Pressable
              accessibilityRole="button"
              disabled={busy || !addendumBody.trim()}
              onPress={() => void submitAddendum()}
              style={s.primaryBtn}
              testID="k02-addendum-btn"
            >
              <Text style={s.primaryText}>{t('care_notes.addendum_submit')}</Text>
            </Pressable>
          </View>
        )}
        {notes.length > 0 ? (
          <View style={s.group}>
            <Text style={s.muted}>{t('care_notes.version_count', { count: activeNote?.version_count ?? 1 })}</Text>
          </View>
        ) : null}
        {backBtn}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  label: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text.primary },
  text: { fontFamily: fontFamilyFor(400), fontSize: 15, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  group: { gap: 8 },
  card: { padding: 14, borderRadius: 10, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  grow: { flex: 1 },
  alertInput: { minHeight: 44, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.input, color: c.text.primary },
  warningBox: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.subtle },
  warningText: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.text.primary },
  option: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.default, gap: 4 },
  optionOn: { borderColor: c.border.brand },
  input: { minHeight: 120, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.input, color: c.text.primary, textAlignVertical: 'top' },
  primaryBtn: { minHeight: 44, padding: 12, borderRadius: 8, backgroundColor: c.surface.brand, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: c.text['on-brand'], fontFamily: fontFamilyFor(600) },
  secondaryBtn: { minHeight: 44, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.input, alignItems: 'center', justifyContent: 'center' },
  errorText: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.feedback.error.DEFAULT },
  successText: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.text.primary },
});

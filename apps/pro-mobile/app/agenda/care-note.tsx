import { tokens } from '@koovela/design-tokens';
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
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CareAlertBanner } from '../../src/care-notes/care-alert-banner';

const c = tokens.color;

/**
 * K02 · Anotação do atendimento no app do colaborador (spec 020 US2, T020; REQ-ANO-011..014).
 * Exibe aviso fixo de que a anotação não substitui o prontuário.
 */
export default function ProCareNoteScreen() {
  const { appointment_id, consumer_id, business_id } = useLocalSearchParams<{
    appointment_id: string;
    consumer_id?: string;
    business_id?: string;
  }>();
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

  async function save() {
    if (!appointment_id || !body.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = activeNote
        ? await editCareNote(activeNote.note_id, { body: body.trim() })
        : await createCareNote(String(appointment_id), {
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
    <SafeAreaView style={s.page} testID="screen-K02">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('care_notes.title')}
        </Text>
        <View style={s.warningBox} testID="k02-warning">
          <Text style={s.warningText}>{t('care_notes.warning_not_medical_record')}</Text>
        </View>
        {consumer_id ? <CareAlertBanner consumerId={String(consumer_id)} businessId={business_id ? String(business_id) : undefined} /> : null}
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
          <Text style={s.muted}>{t('care_notes.photos_hint')}</Text>
        </View>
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
            disabled={busy || !body.trim()}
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
        <Pressable accessibilityRole="button" style={s.secondaryBtn} onPress={() => router.back()}>
          <Text style={s.text}>{t('care_notes.back')}</Text>
        </Pressable>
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

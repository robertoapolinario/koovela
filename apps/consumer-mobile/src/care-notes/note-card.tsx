import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { listMyCareNotes, type CareNoteView } from '@koovela/sdk/care-notes';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

const c = tokens.color;
const fmt = (iso: string) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('pt-BR');

/** Anotação com autor, data e adendos (Figma C03 209:2338; spec 020 US2 e US4). */
export function CareNoteCard({ note }: { readonly note: CareNoteView }) {
  return (
    <View style={s.card} testID="c03-note-card">
      <Text accessibilityRole="header" style={s.title}>
        {t('care_notes.card_title')}
      </Text>
      <Text style={s.muted}>{note.author_name ? t('care_notes.card_by', { name: note.author_name, date: fmt(note.saved_at) }) : fmt(note.saved_at)}</Text>
      <Text style={s.text}>{note.body}</Text>
      {note.addenda.map((a) => (
        <View key={a.addendum_id} style={s.addendum}>
          <Text style={s.muted}>
            {a.author_name ? t('care_notes.card_addendum_by', { name: a.author_name, date: fmtDay(a.created_at) }) : t('care_notes.card_addendum', { date: fmtDay(a.created_at) })}
          </Text>
          <Text style={s.text}>{a.body}</Text>
        </View>
      ))}
    </View>
  );
}

/** Anotações de um atendimento concluído, dentro do detalhe. */
export function AppointmentCareNotes({ appointmentId, businessId }: { readonly appointmentId: string; readonly businessId?: string | undefined }) {
  const [notes, setNotes] = useState<readonly CareNoteView[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void listMyCareNotes(businessId ? { business_id: businessId } : undefined)
      .catch(() => undefined)
      .then((r) => {
        if (!active) return;
        setFailed(r?.status !== 200);
        if (r?.status === 200) setNotes(r.data.items.filter((n) => n.appointment_id === appointmentId));
      });
    return () => {
      active = false;
    };
  }, [appointmentId, businessId]);
  if (failed)
    return (
      <Text accessibilityRole="alert" style={s.error}>
        {t('care_notes.consumer_error')}
      </Text>
    );
  if (notes.length === 0) return null;
  return (
    <View style={s.group} testID="c03-care-notes">
      {notes.map((n) => (
        <CareNoteCard key={n.note_id} note={n} />
      ))}
      <Text style={s.muted}>{t('care_notes.card_privacy')}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  group: { gap: 12 },
  card: { padding: 16, borderRadius: 20, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, gap: 8 },
  title: { fontFamily: fontFamilyFor(600), fontSize: 17, color: c.text.primary },
  text: { fontFamily: fontFamilyFor(400), fontSize: 15, lineHeight: 22, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  addendum: { padding: 12, borderRadius: 12, backgroundColor: c.surface.subtle, gap: 4 },
  error: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.feedback.error.DEFAULT },
});

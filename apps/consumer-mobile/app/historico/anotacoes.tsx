import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { listMyCareNotes, type CareNoteView } from '@koovela/sdk/care-notes';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const c = tokens.color;
const fmtDate = (iso: string) => new Date(iso).toLocaleString('pt-BR');

/**
 * C03 · Anotações no histórico do consumidor no app (spec 020 US2, T020).
 */
export default function ConsumerCareNotesScreen() {
  const [items, setItems] = useState<readonly CareNoteView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void listMyCareNotes()
      .then((res) => {
        if (res.status === 200) setItems(res.data.items);
        else setError(t('care_notes.consumer_error'));
      })
      .catch(() => setError(t('care_notes.consumer_error')))
      .finally(() => setLoading(false));
  }, []);

  return (
    <SafeAreaView style={s.page} testID="screen-C03-care-notes">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('care_notes.consumer_title')}
        </Text>
        <Text style={s.muted}>{t('care_notes.warning_not_medical_record')}</Text>
        {loading ? <Text style={s.muted}>{t('care_notes.loading')}</Text> : null}
        {error ? (
          <Text accessibilityRole="alert" style={s.errorText}>
            {error}
          </Text>
        ) : null}
        {!loading && !error && items.length === 0 ? (
          <Text style={s.muted} testID="c03-empty">
            {t('care_notes.consumer_empty')}
          </Text>
        ) : null}
        {items.map((note) => (
          <View key={note.note_id} style={s.card} testID="c03-note-card">
            <Text style={s.muted}>{fmtDate(note.saved_at)}</Text>
            <Text style={s.text}>{note.body}</Text>
            {note.addenda.map((a) => (
              <View key={a.addendum_id} style={s.addendum}>
                <Text style={s.muted}>{fmtDate(a.created_at)}</Text>
                <Text style={s.text}>{a.body}</Text>
              </View>
            ))}
          </View>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  text: { fontFamily: fontFamilyFor(400), fontSize: 15, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  card: { padding: 14, borderRadius: 10, borderWidth: 1, borderColor: c.border.default, gap: 6 },
  addendum: { paddingTop: 6, borderTopWidth: 1, borderTopColor: c.border.default, gap: 2 },
  errorText: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.feedback.error.DEFAULT },
});

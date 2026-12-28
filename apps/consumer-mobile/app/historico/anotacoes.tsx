import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { listMyCareNotes, type CareNoteView } from '@koovela/sdk/care-notes';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { Redirect, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CareNoteCard } from '../../src/care-notes/note-card';

const c = tokens.color;

/**
 * C03 · Anotações no histórico do consumidor no app (spec 020 US2, T020). Aberta em "Ver anotações" da C33,
 * mostra só as do negócio escolhido.
 */
export default function ConsumerCareNotesScreen() {
  return useFlag('engagement.care_notes') ? <CareNotes /> : <Redirect href="/profile" />;
}

function CareNotes() {
  const { business_id: businessId } = useLocalSearchParams<{ business_id?: string }>();
  const [items, setItems] = useState<readonly CareNoteView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void listMyCareNotes(businessId ? { business_id: businessId } : undefined)
      .then((res) => {
        if (res.status === 200) setItems(res.data.items);
        else setError(t('care_notes.consumer_error'));
      })
      .catch(() => setError(t('care_notes.consumer_error')))
      .finally(() => setLoading(false));
  }, [businessId]);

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
          <CareNoteCard key={note.note_id} note={note} />
        ))}
        {items.length > 0 ? <Text style={s.muted}>{t('care_notes.card_privacy')}</Text> : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  errorText: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.feedback.error.DEFAULT },
});

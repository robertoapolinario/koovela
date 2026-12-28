import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { listConsumerCareNotes, type CareNoteView } from '@koovela/sdk/care-notes';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { careNotesHref } from './href';

const c = tokens.color;

export interface LastNoteProps {
  readonly consumerId: string;
  readonly consumerName: string;
  readonly businessId?: string | undefined;
}

/** "Sua última anotação" no atendimento; o toque abre o histórico do cliente (Figma 212:1191 e 212:1395; spec 020 US2). */
export function LastNote({ consumerId, consumerName, businessId }: LastNoteProps) {
  const [notes, setNotes] = useState<readonly CareNoteView[]>([]);
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void listConsumerCareNotes(consumerId, businessId ? { business_id: businessId } : undefined)
        .catch(() => undefined)
        .then((r) => {
          if (active) setNotes(r?.status === 200 ? r.data.items : []);
        });
      return () => {
        active = false;
      };
    }, [consumerId, businessId]),
  );
  if (notes.length === 0) return null;
  const mine = notes.find((n) => n.is_author);
  return (
    <Pressable accessibilityRole="button" style={s.card} onPress={() => router.push(careNotesHref({ consumerId, consumerName, businessId }))} testID="k02-last-note">
      <Text style={s.label}>
        {mine ? t('care_notes.last_yours', { date: new Date(mine.saved_at).toLocaleDateString('pt-BR') }) : t('care_notes.history_title', { name: consumerName })}
      </Text>
      {mine ? (
        <Text style={s.body} numberOfLines={3}>
          {mine.body}
        </Text>
      ) : null}
    </Pressable>
  );
}

const s = StyleSheet.create({
  card: { minHeight: 44, padding: 14, borderRadius: 12, backgroundColor: c.surface.subtle, gap: 6 },
  label: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.text.primary },
  body: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
});

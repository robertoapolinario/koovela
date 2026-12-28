import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { listConsumerCareNotes, type CareNoteView } from '@koovela/sdk/care-notes';
import { loadItemNames, type Names } from '@koovela/sdk/names';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { Redirect, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { careNoteHref } from '../../src/care-notes/href';

const c = tokens.color;
const DAY_MS = 86_400_000;
const RECENT_DAYS = 90;
const FILTERS = ['all', '90', 'pick'] as const;
type Filter = (typeof FILTERS)[number];

const dayOf = (iso: string) => new Date(iso).toLocaleDateString('pt-BR');
const headingDay = (iso: string) => (dayOf(iso) === dayOf(new Date().toISOString()) ? t('care_notes.today') : dayOf(iso));

function heading(n: CareNoteView): string {
  const date = headingDay(n.saved_at);
  if (n.is_author) return t('care_notes.yours', { date });
  return n.author_name ? t('care_notes.by', { date, name: n.author_name }) : date;
}

/** K02 · Histórico de anotações do cliente, com filtro por data (Figma 212:1395; spec 020 US2). */
export default function CareNotesHistoryRoute() {
  return useFlag('engagement.care_notes') ? <History /> : <Redirect href="/agenda" />;
}

function History() {
  const { consumer_id: consumerId = '', consumer_name: name = t('appointments.client_fallback'), business_id: businessId } = useLocalSearchParams<{
    consumer_id?: string;
    consumer_name?: string;
    business_id?: string;
  }>();
  const [notes, setNotes] = useState<readonly CareNoteView[]>();
  const [failed, setFailed] = useState(false);
  const [items, setItems] = useState<Names>({});
  const [filter, setFilter] = useState<Filter>('all');
  const [day, setDay] = useState<string>();

  useEffect(() => {
    void loadItemNames().then(setItems);
  }, []);
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void listConsumerCareNotes(consumerId, businessId ? { business_id: businessId } : undefined)
        .catch(() => undefined)
        .then((r) => {
          if (!active) return;
          setFailed(r?.status !== 200);
          if (r?.status === 200) setNotes(r.data.items);
        });
      return () => {
        active = false;
      };
    }, [consumerId, businessId]),
  );

  const days = [...new Set((notes ?? []).map((n) => dayOf(n.saved_at)))];
  const since = Date.now() - RECENT_DAYS * DAY_MS;
  const shown = (notes ?? []).filter((n) => {
    if (filter === '90') return new Date(n.saved_at).getTime() >= since;
    return filter === 'all' || !day || dayOf(n.saved_at) === day;
  });
  const open = (n: CareNoteView) => router.push(careNoteHref({ appointmentId: n.appointment_id, consumerId, consumerName: name, businessId }));

  return (
    <SafeAreaView style={s.page} testID="screen-K02-notes">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('care_notes.history_title', { name })}
        </Text>
        <View style={s.chips} accessibilityRole="radiogroup" accessibilityLabel={t('care_notes.history_filters')}>
          {FILTERS.map((f) => (
            <Chip key={f} label={t(`care_notes.history_${f}`)} on={filter === f} onPress={() => setFilter(f)} testID={`k02-filter-${f}`} />
          ))}
        </View>
        {filter === 'pick' ? (
          <View style={s.chips} accessibilityRole="radiogroup" accessibilityLabel={t('care_notes.history_pick')}>
            {days.map((d) => (
              <Chip key={d} label={d} on={day === d} onPress={() => setDay(d)} testID={`k02-day-${d}`} />
            ))}
          </View>
        ) : null}
        {failed ? (
          <Text accessibilityRole="alert" style={s.error}>
            {t('care_notes.history_error')}
          </Text>
        ) : !notes ? (
          <Text style={s.muted}>{t('care_notes.loading')}</Text>
        ) : shown.length === 0 ? (
          <Text style={s.muted}>{t('care_notes.history_empty')}</Text>
        ) : (
          shown.map((n) => (
            <View key={n.note_id} style={s.card} testID="k02-history-note">
              <Text style={s.heading}>{heading(n)}</Text>
              {n.item_id && items[n.item_id] ? <Text style={s.muted}>{items[n.item_id]}</Text> : null}
              <Text style={s.text}>{n.body}</Text>
              {n.addenda.map((a) => (
                <Text key={a.addendum_id} style={s.muted}>
                  {t('records.addendum', { date: dayOf(a.created_at), body: a.body })}
                </Text>
              ))}
              {n.is_author ? (
                <View style={s.actions}>
                  <Pressable accessibilityRole="button" style={s.btn} onPress={() => open(n)} testID={`k02-open-${n.note_id}`}>
                    <Text style={s.btnText}>{t(n.state === 'closed' ? 'care_notes.write_addendum' : 'care_notes.edit')}</Text>
                  </Pressable>
                  {n.state === 'closed' ? null : (
                    <Text style={s.muted}>{t('care_notes.edit_until', { date: new Date(n.editable_until).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) })}</Text>
                  )}
                </View>
              ) : null}
            </View>
          ))
        )}
        <Pressable accessibilityRole="button" style={s.btn} onPress={() => router.back()}>
          <Text style={s.btnText}>{t('care_notes.back')}</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

function Chip({ label, on, onPress, testID }: { readonly label: string; readonly on: boolean; readonly onPress: () => void; readonly testID: string }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ selected: on }} onPress={onPress} style={[s.chip, on ? s.chipOn : null]} testID={testID}>
      <Text style={on ? s.chipTextOn : s.chipText}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, justifyContent: 'center' },
  chipOn: { backgroundColor: c.surface.brand, borderColor: c.surface.brand },
  chipText: { fontFamily: fontFamilyFor(500), fontSize: 13, color: c.text.primary },
  chipTextOn: { fontFamily: fontFamilyFor(500), fontSize: 13, color: c.text['on-brand'] },
  card: { padding: 16, borderRadius: 20, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, gap: 8 },
  heading: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  text: { fontFamily: fontFamilyFor(400), fontSize: 15, lineHeight: 22, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  btn: { minHeight: 44, paddingHorizontal: 18, borderRadius: 999, borderWidth: 1, borderColor: c.border.strong, alignItems: 'center', justifyContent: 'center' },
  btnText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.heading },
  error: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.feedback.error.DEFAULT },
});

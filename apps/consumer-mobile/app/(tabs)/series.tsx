import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { changeOccurrence, listMySeries, type Series } from '@koovela/sdk/series';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const c = tokens.color;

type SeriesItem = Series & { readonly local_time?: string };

const fmt = (iso: string) => new Date(iso).toLocaleString('pt-BR');

/** C14 · Minhas séries (Spec 013, T016): regra, estado, próximas vezes e conflitos, com a escolha de outro horário (US2). */
export default function ConsumerMobileSeries() {
  const [items, setItems] = useState<readonly SeriesItem[] | null>(null);

  const load = useCallback(() => {
    void listMySeries().then((r) => {
      const data = (r.data ?? {}) as { items?: SeriesItem[] };
      setItems(r.status === 200 ? (data.items ?? []) : []);
    });
  }, []);
  useFocusEffect(load);

  async function choose(seriesId: string, sequence: number, index: number) {
    await changeOccurrence(seriesId, sequence, 'choose-alternative', { scope: 'this', alternative_index: index }, { headers: { 'Idempotency-Key': `${seriesId}-${sequence}-${index}` } });
    load();
  }

  return (
    <SafeAreaView style={s.page} testID="screen-C14">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('series.my_series')}
        </Text>
        {items === null ? (
          <Text style={s.muted}>{t('series.loading')}</Text>
        ) : items.length === 0 ? (
          <Text style={s.muted} testID="c14-empty">
            {t('series.empty')}
          </Text>
        ) : (
          items.map((it) => (
            <View key={it.series_id} style={s.card} testID="c14-series">
              <Text style={s.rowText}>
                {t('series.rule_summary', {
                  frequency: t(`series.frequency_${it.rule?.frequency ?? 'weekly'}`),
                  time: it.local_time ?? '',
                })}
              </Text>
              <Text style={s.muted}>{t(`series.state_${it.state}`)}</Text>
              {it.occurrences
                .filter((o) => o.planned_start && new Date(o.planned_start).getTime() > Date.now())
                .map((o) => (
                  <View key={o.sequence} style={s.occurrence}>
                    <Text style={o.state === 'in_conflict' ? s.conflict : s.rowText}>
                      {t('series.occurrence_number', { n: o.sequence ?? 0 })} · {fmt(o.planned_start!)}
                      {o.state === 'in_conflict' && o.conflict_deadline
                        ? ` · ${t('series.occurrence_in_conflict', { deadline: fmt(o.conflict_deadline) })}`
                        : ''}
                    </Text>
                    {o.state === 'in_conflict'
                      ? (o.alternatives ?? []).map((alt, i) => (
                          <Pressable
                            key={`${alt.start}-${alt.professional_id}`}
                            accessibilityRole="button"
                            accessibilityLabel={`${t('series.choose_alternative')}: ${fmt(alt.start!)}`}
                            style={s.option}
                            onPress={() => void choose(it.series_id, o.sequence ?? 0, i)}
                            testID="c14-alternative"
                          >
                            <Text style={s.rowText}>{fmt(alt.start!)}</Text>
                          </Pressable>
                        ))
                      : null}
                  </View>
                ))}
            </View>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontSize: 22, fontWeight: '700', color: c.text.primary },
  card: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.default, gap: 6 },
  rowText: { fontSize: 15, color: c.text.primary },
  muted: { fontSize: 13, color: c.text.secondary },
  conflict: { fontSize: 15, color: c.feedback.error.DEFAULT },
  occurrence: { gap: 6 },
  option: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.default },
});

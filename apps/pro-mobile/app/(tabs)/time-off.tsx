import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import {
  cancelTimeOff,
  createTimeOff,
  getMyProProfile,
  listSwaps,
  listTimeOff,
  progressSwap,
  type ShiftSwapItem,
  type TimeOffItem,
} from '@koovela/sdk/workforce';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;

/** K04 · Folgas e trocas de turno (spec 007 US3/US4, app do colaborador). */
export default function TimeOffScreen() {
  const [proId, setProId] = useState<string>();
  const [timeOffs, setTimeOffs] = useState<TimeOffItem[]>([]);
  const [swaps, setSwaps] = useState<ShiftSwapItem[]>([]);
  const [reason, setReason] = useState('');
  const [statusMsg, setStatusMsg] = useState<string>();

  const load = useCallback(async () => {
    const [pr, to, sw] = await Promise.all([
      getMyProProfile().catch(() => undefined),
      listTimeOff().catch(() => undefined),
      listSwaps().catch(() => undefined),
    ]);
    if (pr?.status === 200) setProId(pr.data.professional_id);
    if (to?.status === 200 && Array.isArray(to.data?.items)) setTimeOffs(to.data.items);
    if (sw?.status === 200 && Array.isArray(sw.data?.items)) setSwaps(sw.data.items);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function requestDayOff() {
    const start = new Date(Date.now() + 86_400_000).toISOString();
    const end = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const r = await createTimeOff({
      ...(proId ? { professional_id: proId } : {}),
      starts_at: start,
      ends_at: end,
      kind: 'day_off',
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    }).catch(() => undefined);
    if (r?.status === 201) {
      setReason('');
      setStatusMsg(t('workforce.time_off_created'));
      await load();
    }
  }

  return (
    <SafeAreaView testID="screen-K04" style={s.page}>
      <ScrollView contentContainerStyle={s.content}>
        <Text style={s.title}>{t('workforce.time_off_title')}</Text>
        {statusMsg ? <Text style={s.muted}>{statusMsg}</Text> : null}
        <View style={s.card}>
          <TextInput
            accessibilityLabel={t('workforce.time_off_reason')}
            placeholder={t('workforce.time_off_reason')}
            value={reason}
            onChangeText={setReason}
            style={s.input}
          />
          <Pressable accessibilityRole="button" onPress={() => void requestDayOff()} style={s.btn}>
            <Text style={s.btnText}>{t('workforce.request_time_off')}</Text>
          </Pressable>
        </View>
        {timeOffs.map((item) => (
          <View key={item.time_off_id} style={s.card}>
            <Text style={s.rowTitle}>
              {item.kind} · {item.state}
            </Text>
            <Text style={s.muted}>
              {item.starts_at} → {item.ends_at}
            </Text>
            {item.state === 'requested' || item.state === 'approved' ? (
              <Pressable accessibilityRole="button" onPress={() => void cancelTimeOff(item.time_off_id).then(() => load())} style={s.btnSecondary}>
                <Text style={s.rowTitle}>{t('workforce.cancel')}</Text>
              </Pressable>
            ) : null}
          </View>
        ))}
        <Text style={s.section}>{t('workforce.swaps_title')}</Text>
        {swaps.map((sw) => (
          <View key={sw.swap_id} style={s.card}>
            <Text style={s.rowTitle}>
              {sw.date_a} ↔ {sw.date_b} · {sw.state}
            </Text>
            {sw.state === 'proposed' ? (
              <Pressable accessibilityRole="button" onPress={() => void progressSwap(sw.swap_id, 'accept').then(() => load())} style={s.btnSecondary}>
                <Text style={s.rowTitle}>{t('workforce.accept_swap')}</Text>
              </Pressable>
            ) : null}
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
  section: { fontFamily: fontFamilyFor(600), fontSize: 18, color: c.text.primary, marginTop: 8 },
  rowTitle: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 14, padding: 14, gap: 8 },
  input: { borderWidth: 1, borderColor: c.border.default, borderRadius: 10, padding: 10, color: c.text.primary },
  btn: { backgroundColor: c.surface.brand, borderRadius: 10, padding: 12, alignItems: 'center' },
  btnSecondary: { borderWidth: 1, borderColor: c.border.default, borderRadius: 10, padding: 10, alignItems: 'center' },
  btnText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
});

import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { getMyCommissions, type CommissionLedgerResponse } from '@koovela/sdk/workforce';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;
const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

/** K03 · Minhas comissões (spec 007 US5, app do colaborador). */
export default function CommissionsScreen() {
  const [period, setPeriod] = useState<'week' | 'month'>('month');
  const [ledger, setLedger] = useState<CommissionLedgerResponse>();

  const load = useCallback(async (p: 'week' | 'month') => {
    const r = await getMyCommissions({ period: p }).catch(() => undefined);
    if (r?.status === 200) setLedger(r.data);
  }, []);

  useEffect(() => {
    void load(period);
  }, [period, load]);

  return (
    <SafeAreaView testID="screen-K03" style={s.page}>
      <ScrollView contentContainerStyle={s.content}>
        <Text style={s.title}>{t('workforce.pro_commissions_title')}</Text>
        <View style={s.row}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setPeriod('week')}
            style={[s.chip, period === 'week' && s.chipActive]}
          >
            <Text style={s.chipText}>{t('workforce.period_week')}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => setPeriod('month')}
            style={[s.chip, period === 'month' && s.chipActive]}
          >
            <Text style={s.chipText}>{t('workforce.period_month')}</Text>
          </Pressable>
        </View>
        {ledger ? (
          <View style={s.stack}>
            <View style={s.card}>
              <Text style={s.muted}>{t('workforce.total_estimated')}</Text>
              <Text testID="k03-estimated" style={s.value}>
                {brl(ledger.total_estimated.amount_cents)}
              </Text>
              <Text style={s.muted}>{t('workforce.total_confirmed')}</Text>
              <Text testID="k03-confirmed" style={s.value}>
                {brl(ledger.total_confirmed.amount_cents)}
              </Text>
            </View>
            {ledger.entries.length === 0 ? (
              <Text style={s.muted}>{t('workforce.no_entries')}</Text>
            ) : (
              ledger.entries.map((entry) => (
                <View key={entry.entry_id} style={s.card}>
                  <Text style={s.value}>{brl(entry.amount.amount_cents)}</Text>
                  <Text style={s.muted}>
                    {entry.kind} · {entry.status} · {entry.created_at}
                  </Text>
                </View>
              ))
            )}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  stack: { gap: 10 },
  row: { flexDirection: 'row', gap: 8 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  value: { fontFamily: fontFamilyFor(600), fontSize: 18, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 14, padding: 14, gap: 4 },
  chip: { borderWidth: 1, borderColor: c.border.default, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  chipActive: { backgroundColor: c.surface.brand },
  chipText: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text.primary },
});

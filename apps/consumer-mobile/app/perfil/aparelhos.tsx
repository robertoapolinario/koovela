import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { LinkButton } from '@koovela/ui-native';
import { listMySessions, revokeMySession, type ListMySessions200 } from '@koovela/sdk/identity';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

/** Aparelhos conectados (spec 003, T082; C18 › Conta): sessões com aparelho, país e último uso; encerrar. */
const c = tokens.color;
const fmt = (iso: string) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));

export default function Aparelhos() {
  const [items, setItems] = useState<ListMySessions200['items']>([]);
  const [notice, setNotice] = useState<string>();
  const load = useCallback(async () => {
    const r = await listMySessions();
    if (r.status === 200) setItems(r.data.items);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <SafeAreaView style={s.page} testID="screen-C18-devices">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('profile.devices_title')}
        </Text>
        <Text style={s.small}>{t('profile.devices_subtitle')}</Text>
        {notice ? <Text style={s.small}>{notice}</Text> : null}
        <View style={s.card}>
          {items.map((i) => (
            <View key={i.session_id} style={s.row} testID="device">
              <View style={s.flex}>
                <Text style={s.rowText}>
                  {i.device_name ?? t('profile.unknown_device')}
                  {i.country ? ` · ${i.country}` : ''}
                </Text>
                <Text style={s.small}>{i.current ? t('profile.this_device') : t('profile.last_used', { date: fmt(i.last_used_at) })}</Text>
              </View>
              {!i.current ? (
                <LinkButton
                  label={t('profile.end')}
                  onPress={() =>
                    void revokeMySession(i.session_id).then(async () => {
                      setNotice(t('profile.ended'));
                      await load();
                    })
                  }
                  testID={`end-${i.session_id}`}
                />
              ) : null}
            </View>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24, gap: 14 },
  title: { fontFamily: fontFamilyFor(600), fontSize: 24, lineHeight: 29, color: c.text.primary },
  small: { fontFamily: fontFamilyFor(400), fontSize: 13, lineHeight: 19, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 18, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  flex: { flex: 1 },
  rowText: { fontFamily: fontFamilyFor(400), fontSize: 15, lineHeight: 22, color: c.text.primary },
});

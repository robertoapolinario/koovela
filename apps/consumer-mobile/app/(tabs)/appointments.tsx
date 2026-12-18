import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { listMyAppointments, type MyAppointmentItem } from '@koovela/sdk/appointments';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;
const fmtDate = (iso: string) => new Date(iso).toLocaleString('pt-BR');

/** C03 · Meus agendamentos no app do consumidor (Próximos / Anteriores; Spec 009). */
export default function ConsumerAppointmentsTab() {
  const [scope, setScope] = useState<'upcoming' | 'past'>('upcoming');
  const [items, setItems] = useState<MyAppointmentItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    void listMyAppointments({ scope, limit: 20 })
      .then((r) => {
        if (r.status === 200 && Array.isArray(r.data?.items)) setItems(r.data.items);
        else setItems([]);
      })
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, [scope]);

  return (
    <SafeAreaView style={s.page} testID="screen-C03">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('appointments.my_appointments')}
        </Text>
        <View style={s.tabs}>
          <Pressable
            accessibilityRole="tab"
            style={[s.tab, scope === 'upcoming' && s.tabActive]}
            onPress={() => setScope('upcoming')}
          >
            <Text style={scope === 'upcoming' ? s.tabActiveText : s.tabText}>{t('appointments.scope_upcoming')}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="tab"
            style={[s.tab, scope === 'past' && s.tabActive]}
            onPress={() => setScope('past')}
          >
            <Text style={scope === 'past' ? s.tabActiveText : s.tabText}>{t('appointments.scope_past')}</Text>
          </Pressable>
        </View>

        {loading ? (
          <Text style={s.muted}>{t('appointments.loading')}</Text>
        ) : items.length === 0 ? (
          <Text style={s.muted} testID="c03-empty">
            {t('appointments.empty_appointments')}
          </Text>
        ) : (
          items.map((item) => (
            <Pressable
              key={item.appointment_id}
              testID="c03-item"
              style={s.card}
              onPress={() => router.push(`/appointments/${item.appointment_id}`)}
            >
              <Text style={s.cardTitle}>{item.service_name}</Text>
              <Text style={s.muted}>
                {item.business_name} · {item.branch_name}
              </Text>
              <Text style={s.muted}>
                {fmtDate(item.start_at)} · {item.professional_display_name} · {item.state}
              </Text>
            </Pressable>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  tabs: { flexDirection: 'row', gap: 8 },
  tab: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8, borderWidth: 1, borderColor: c.border.default },
  tabActive: { backgroundColor: c.surface.brand, borderColor: c.surface.brand },
  tabText: { color: c.text.primary, fontFamily: fontFamilyFor(600) },
  tabActiveText: { color: c.surface.card, fontFamily: fontFamilyFor(600) },
  card: { padding: 14, borderRadius: 10, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, gap: 4 },
  cardTitle: { fontFamily: fontFamilyFor(600), fontSize: 16, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
});

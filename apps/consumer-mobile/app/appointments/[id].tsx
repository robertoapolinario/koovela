import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import {
  cancelMyAppointment,
  getMyAppointment,
  type Appointment,
} from '@koovela/sdk/appointments';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;
const fmtDate = (iso: string) => new Date(iso).toLocaleString('pt-BR');

/** C12 · Detalhe do agendamento + C13 ações de cancelamento no app do consumidor (Spec 009). */
export default function ConsumerMobileAppointmentDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [appt, setAppt] = useState<Appointment | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    const r = await getMyAppointment(String(id));
    if (r.status === 200) setAppt(r.data);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function doCancel() {
    if (!appt) return;
    const r = await cancelMyAppointment(
      appt.appointment_id,
      { reason: 'Cancelado pelo aplicativo' },
      { headers: { 'Idempotency-Key': String(Date.now()) } },
    );
    if (r.status === 200) setAppt(r.data);
  }

  if (!appt) {
    return (
      <SafeAreaView style={s.page} testID="screen-C12-loading">
        <Text style={s.muted}>{t('appointments.loading')}</Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.page} testID="screen-C12">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {appt.service_name}
        </Text>
        <Text style={s.rowText}>
          {appt.business?.name} · {appt.branch?.name}
        </Text>
        <Text style={s.muted}>
          {fmtDate(appt.start_at)} · {appt.professional.display_name} · {appt.state}
        </Text>
        {appt.branch?.address_full ? (
          <Text style={s.rowText} testID="c12-address">
            {t('appointments.address_value', { address: appt.branch.address_full })}
          </Text>
        ) : null}
        {appt.allowed_actions.includes('cancel') ? (
          <View style={s.actions}>
            <Pressable style={s.cancelBtn} onPress={() => void doCancel()} testID="c13-cancel-btn">
              <Text style={s.cancelText}>{t('appointments.cancel_appointment')}</Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  rowText: { fontFamily: fontFamilyFor(400), fontSize: 15, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  actions: { marginTop: 12, gap: 8 },
  cancelBtn: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.feedback.error.DEFAULT, alignItems: 'center' },
  cancelText: { color: c.feedback.error.DEFAULT, fontFamily: fontFamilyFor(600) },
});

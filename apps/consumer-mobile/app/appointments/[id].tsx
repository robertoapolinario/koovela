import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import {
  cancelMyAppointment,
  getMyAppointment,
  type Appointment,
} from '@koovela/sdk/appointments';
import { createSeriesFromAppointment, type SeriesInput } from '@koovela/sdk/series';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;
const FREQUENCIES: readonly SeriesInput['frequency'][] = ['weekly', 'every_2_weeks', 'every_3_weeks', 'every_4_weeks', 'monthly_by_weekday_position'];
const SERIES_TAB = '/(tabs)/series';

const fmtDate = (iso: string) => new Date(iso).toLocaleString('pt-BR');

/**
 * C12 · Detalhe do agendamento + C13 ações de cancelamento no app do consumidor (Spec 009), com "Repetir"
 * (Spec 013, T016): cria a série com a frequência escolhida, 10 vezes e pagamento no local; o restante da
 * regra (término, sinal) fica na tela web W11 até o protótipo do C12 trazer os campos.
 */
export default function ConsumerMobileAppointmentDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [appt, setAppt] = useState<Appointment | null>(null);
  const [repeat, setRepeat] = useState<SeriesInput['frequency'] | null>(null);
  const [repeatError, setRepeatError] = useState<string | null>(null);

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

  async function doRepeat() {
    if (!appt || !repeat) return;
    setRepeatError(null);
    const r = await createSeriesFromAppointment(
      appt.appointment_id,
      { frequency: repeat, ends: 'after_n', after_n: 10, payment_mode: 'on_site' },
      { headers: { 'Idempotency-Key': `${appt.appointment_id}-${repeat}` } },
    );
    if (r.status === 201) router.push(SERIES_TAB);
    else setRepeatError((r.data as unknown as { detail?: string } | undefined)?.detail ?? t('series.repeat_title'));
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
        {appt.state === 'CONFIRMADO' ? (
          <View style={s.actions} testID="c12-repeat">
            <Text accessibilityRole="header" style={s.rowText}>
              {t('series.repeat_title')}
            </Text>
            {FREQUENCIES.map((f) => (
              <Pressable
                key={f}
                accessibilityRole="radio"
                accessibilityState={{ selected: repeat === f }}
                style={[s.option, repeat === f ? s.optionOn : null]}
                onPress={() => setRepeat(f)}
              >
                <Text style={s.rowText}>{t(`series.frequency_${f}`)}</Text>
              </Pressable>
            ))}
            {repeatError ? (
              <Text accessibilityRole="alert" style={s.cancelText}>
                {repeatError}
              </Text>
            ) : null}
            <Pressable style={s.primaryBtn} disabled={!repeat} onPress={() => void doRepeat()} testID="c12-repeat-confirm">
              <Text style={s.primaryText}>{t('series.confirm_repeat')}</Text>
            </Pressable>
          </View>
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
  option: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.default },
  optionOn: { borderColor: c.border.brand },
  primaryBtn: { padding: 12, borderRadius: 8, backgroundColor: c.surface.brand, alignItems: 'center' },
  primaryText: { color: c.text['on-brand'], fontFamily: fontFamilyFor(600) },
});

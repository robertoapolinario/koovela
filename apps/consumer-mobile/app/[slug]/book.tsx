import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import {
  confirmMyAppointment,
  createDraftAppointment,
  type Appointment,
} from '@koovela/sdk/appointments';
import { getConsumerAvailability } from '@koovela/sdk/scheduling';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;
const fmtDate = (iso: string) => new Date(iso).toLocaleString('pt-BR');
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

/** C07 (Escolha de profissional e horário) + C08 (Resumo, hold 10 min, nota e confirmação) no consumer-mobile. */
export default function ConsumerMobileBookScreen() {
  const { slug, branch_id, item_kind, item_id } = useLocalSearchParams<{
    slug: string;
    branch_id: string;
    item_kind?: string;
    item_id: string;
  }>();
  const [dateIso] = useState(() => new Date().toISOString().slice(0, 10));
  const [slots, setSlots] = useState<string[]>([]);
  const [draft, setDraft] = useState<Appointment | null>(null);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!slug || !branch_id || !item_id) return;
    void getConsumerAvailability(String(slug), {
      branch_id: String(branch_id),
      item_kind: item_kind === 'combo' ? 'combo' : 'service',
      item_id: String(item_id),
      from: dateIso,
      days: 1,
    })
      .then((r) => {
        if (r.status === 200) {
          const d = r.data as unknown as { days?: { starts: { start: string }[] }[] };
          setSlots((d.days?.[0]?.starts ?? []).map((x) => x.start));
        }
      })
      .catch(() => setSlots([]));
  }, [slug, branch_id, item_kind, item_id, dateIso]);

  async function pickSlot(startIso: string) {
    setErr(null);
    const r = await createDraftAppointment(
      String(slug),
      {
        branch_id: String(branch_id),
        item_kind: item_kind === 'combo' ? 'combo' : 'service',
        item_id: String(item_id),
        start: startIso,
        src: 'direct',
        channel: 'consumer_app',
      },
      { headers: { 'Idempotency-Key': String(Date.now()) } },
    );
    if (r.status === 201) setDraft(r.data);
    else setErr('Não foi possível reservar este horário.');
  }

  async function confirm() {
    if (!draft) return;
    setErr(null);
    const r = await confirmMyAppointment(
      draft.appointment_id,
      { note: note.trim() || null },
      { headers: { 'Idempotency-Key': String(Date.now()) } },
    );
    if (r.status === 200) {
      if (r.data.state === 'PENDENTE_PAGAMENTO') {
        router.replace(`/booking/payment?appointment_id=${encodeURIComponent(r.data.appointment_id)}&slug=${encodeURIComponent(String(slug ?? ''))}`);
        return;
      }
      router.replace(`/appointments/${r.data.appointment_id}`);
    } else {
      setErr('Não foi possível confirmar.');
    }
  }

  return (
    <SafeAreaView style={s.page} testID={draft ? 'screen-C08' : 'screen-C07'}>
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {draft ? t('appointments.confirm_booking') : t('appointments.choose_slot')}
        </Text>
        {err ? <Text style={s.error}>{err}</Text> : null}

        {draft ? (
          <View style={s.card}>
            <Text style={s.rowText}>{draft.service_name}</Text>
            <Text style={s.muted}>{draft.professional.display_name}</Text>
            <Text style={s.muted}>{fmtDate(draft.start_at)}</Text>
            <TextInput
              style={s.input}
              placeholder={t('appointments.note_placeholder')}
              maxLength={300}
              value={note}
              onChangeText={setNote}
              testID="c08-note-input"
            />
            <Pressable style={s.primaryBtn} onPress={() => void confirm()} testID="c08-confirm-btn">
              <Text style={s.primaryBtnText}>{t('appointments.confirm_booking')}</Text>
            </Pressable>
          </View>
        ) : (
          <View style={s.slots}>
            {slots.length === 0 ? (
              <Text style={s.muted}>{t('appointments.no_slots_today')}</Text>
            ) : (
              slots.map((st) => (
                <Pressable key={st} style={s.slotBtn} onPress={() => void pickSlot(st)} testID="c07-slot">
                  <Text style={s.rowText}>{fmtTime(st)}</Text>
                </Pressable>
              ))
            )}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  card: { padding: 14, borderRadius: 10, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, gap: 10 },
  slots: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  slotBtn: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card },
  primaryBtn: { padding: 14, borderRadius: 8, backgroundColor: c.surface.brand, alignItems: 'center' },
  primaryBtnText: { color: c.surface.card, fontFamily: fontFamilyFor(600) },
  rowText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  error: { fontFamily: fontFamilyFor(400), color: c.feedback.error.DEFAULT, fontSize: 13 },
  input: { borderWidth: 1, borderColor: c.border.default, borderRadius: 8, padding: 10, color: c.text.primary },
});

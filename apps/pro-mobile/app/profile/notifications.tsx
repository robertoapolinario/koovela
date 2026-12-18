/* eslint-disable i18next/no-literal-string */
import { tokens } from '@koovela/design-tokens';
import { apiBaseFromHost } from '@koovela/sdk';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;

/**
 * T045 (spec 011, REQ-NOT-043/050/051): K05 — Preferências de avisos da equipe no app do profissional.
 * Avisos de segurança não podem ser desligados.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (K05).
 */
export default function ProNotificationPreferencesMobile() {
  const [newBookingPush, setNewBookingPush] = useState(true);
  const [changesPush, setChangesPush] = useState(true);
  const [attendancePush, setAttendancePush] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setSavedMsg(null);
    try {
      const base = apiBaseFromHost('app.koovela.com', 'https:');
      const res = await fetch(`${base}/v1/pro/notification-preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          new_booking_push: newBookingPush,
          changes_push: changesPush,
          attendance_push: attendancePush,
          security_alerts: true,
        }),
      });
      if (res.ok) setSavedMsg('Preferências salvas.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeAreaView style={s.page} testID="screen-K05">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          Avisos da operação
        </Text>
        <Text style={s.subtitle}>
          Configure os avisos em tempo real sobre seus atendimentos.
        </Text>

        <View style={s.card}>
          <View style={s.row}>
            <Text style={s.label}>Novo agendamento (push)</Text>
            <Switch
              accessibilityLabel="Novo agendamento por push"
              value={newBookingPush}
              onValueChange={setNewBookingPush}
            />
          </View>
          <View style={s.row}>
            <Text style={s.label}>Cancelamento, remarcação ou troca</Text>
            <Switch
              accessibilityLabel="Cancelamento, remarcação ou troca"
              value={changesPush}
              onValueChange={setChangesPush}
            />
          </View>
          <View style={s.row}>
            <Text style={s.label}>Presença confirmada pelo cliente</Text>
            <Switch
              accessibilityLabel="Presença confirmada pelo cliente"
              value={attendancePush}
              onValueChange={setAttendancePush}
            />
          </View>
          <View style={s.row}>
            <Text style={s.label}>Avisos de segurança (obrigatório)</Text>
            <Switch
              accessibilityLabel="Avisos de segurança obrigatórios"
              value={true}
              disabled={true}
            />
          </View>
        </View>

        {savedMsg && <Text style={s.saved}>{savedMsg}</Text>}

        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={() => void save()}
          style={s.saveBtn}
        >
          <Text style={s.saveBtnText}>{saving ? 'Salvando...' : 'Salvar preferências'}</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 16, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  subtitle: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  card: {
    backgroundColor: c.surface.card,
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: c.border.default,
    gap: 12,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  label: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary, flex: 1 },
  saved: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text.brand },
  saveBtn: {
    backgroundColor: c.surface.brand,
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
  },
  saveBtnText: { fontFamily: fontFamilyFor(600), color: c.text['on-brand'], fontSize: 14 },
});

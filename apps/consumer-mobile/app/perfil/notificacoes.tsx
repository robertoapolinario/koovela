/* eslint-disable i18next/no-literal-string */
import { tokens } from '@koovela/design-tokens';
import { apiBaseFromHost } from '@koovela/sdk';
import {
  applyPreferences,
  PREFERENCE_SWITCHES,
  preferencesBody,
  type PreferenceGroup,
  type PreferencesPayload,
  type PreferenceSwitch,
} from '@koovela/sdk/notification-preferences';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { OfferOptinSettings } from '../../src/waitlist/offer-optin';

const c = tokens.color;

const DEFAULT_GROUPS: PreferenceGroup[] = [
  {
    group: 'essential',
    label: 'Agendamentos e confirmações',
    channels: { push: true, sms: true, email: true, whatsapp: false },
    browser: false,
  },
  {
    group: 'reminders',
    label: 'Lembretes de horário',
    channels: { push: true, sms: true, email: true, whatsapp: false },
    browser: false,
  },
  {
    group: 'post_service',
    label: 'Avaliações após atendimento',
    channels: { push: true, sms: true, email: true, whatsapp: false },
    browser: false,
  },
];

/**
 * T041 (spec 011, REQ-NOT-040): C18 — Preferências de notificação do consumidor.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (C18).
 */
export default function ConsumerNotificationPreferencesMobile() {
  const [groups, setGroups] = useState<PreferenceGroup[]>(DEFAULT_GROUPS);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const base = apiBaseFromHost('app.koovela.com', 'https:');

  useEffect(() => {
    void fetch(`${base}/v1/consumer/notification-preferences`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: PreferencesPayload | null) => setGroups((prev) => applyPreferences(prev, data)))
      .catch(() => {});
  }, [base]);

  const toggleChannel = (groupIdx: number, channel: PreferenceSwitch, value: boolean) => {
    setGroups((prev) =>
      prev.map((g, idx) => (idx === groupIdx ? { ...g, channels: { ...g.channels, [channel]: value } } : g)),
    );
  };

  const save = async () => {
    setSaving(true);
    setSavedMsg(null);
    try {
      const res = await fetch(`${base}/v1/consumer/notification-preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(preferencesBody(groups)),
      });
      if (res.ok) setSavedMsg('Preferências salvas.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeAreaView style={s.page} testID="screen-C18">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          Preferências de avisos
        </Text>
        <Text style={s.subtitle}>
          Escolha por onde deseja receber cada tipo de aviso. Avisos essenciais permanecem na central.
        </Text>

        {groups.map((g, idx) => (
          <View key={g.group} style={s.card}>
            <Text style={s.groupTitle}>{g.label}</Text>
            {PREFERENCE_SWITCHES.map((ch) => (
              <View key={ch} style={s.row}>
                <Text style={s.channelLabel}>{ch.toUpperCase()}</Text>
                <Switch
                  accessibilityLabel={`${g.label} por ${ch}`}
                  value={g.channels[ch]}
                  onValueChange={(v) => toggleChannel(idx, ch, v)}
                />
              </View>
            ))}
          </View>
        ))}

        {savedMsg && <Text style={s.saved}>{savedMsg}</Text>}

        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={() => void save()}
          style={s.saveBtn}
        >
          <Text style={s.saveBtnText}>{saving ? 'Salvando...' : 'Salvar preferências'}</Text>
        </Pressable>

        <OfferOptinSettings />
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
    gap: 8,
  },
  groupTitle: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  channelLabel: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary },
  saved: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text.brand },
  saveBtn: {
    backgroundColor: c.surface.brand,
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
  },
  saveBtnText: { fontFamily: fontFamilyFor(600), color: c.text['on-brand'], fontSize: 14 },
});

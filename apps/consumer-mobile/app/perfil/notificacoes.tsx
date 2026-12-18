/* eslint-disable i18next/no-literal-string */
import { tokens } from '@koovela/design-tokens';
import { apiBaseFromHost } from '@koovela/sdk';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;

interface PrefGroup {
  group: string;
  label: string;
  essential: boolean;
  channels: {
    in_app: boolean;
    push: boolean;
    sms: boolean;
    email: boolean;
    whatsapp: boolean;
  };
}

const DEFAULT_GROUPS: PrefGroup[] = [
  {
    group: 'scheduling',
    label: 'Agendamentos e confirmações',
    essential: true,
    channels: { in_app: true, push: true, sms: true, email: true, whatsapp: false },
  },
  {
    group: 'reminders',
    label: 'Lembretes de horário',
    essential: true,
    channels: { in_app: true, push: true, sms: true, email: false, whatsapp: false },
  },
  {
    group: 'reviews',
    label: 'Avaliações após atendimento',
    essential: false,
    channels: { in_app: true, push: true, sms: false, email: true, whatsapp: false },
  },
];

/**
 * T041 (spec 011, REQ-NOT-040): C18 — Preferências de notificação do consumidor.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (C18).
 */
export default function ConsumerNotificationPreferencesMobile() {
  const [groups, setGroups] = useState<PrefGroup[]>(DEFAULT_GROUPS);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const base = apiBaseFromHost('app.koovela.com', 'https:');

  useEffect(() => {
    void fetch(`${base}/v1/consumer/notification-preferences`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { groups?: PrefGroup[] } | null) => {
        if (data?.groups && Array.isArray(data.groups)) setGroups(data.groups);
      })
      .catch(() => {});
  }, [base]);

  const toggleChannel = (
    groupIdx: number,
    channel: keyof PrefGroup['channels'],
    value: boolean,
  ) => {
    setGroups((prev) =>
      prev.map((g, idx) => {
        if (idx !== groupIdx) return g;
        if (g.essential && channel === 'in_app') return g;
        return { ...g, channels: { ...g.channels, [channel]: value } };
      }),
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
        body: JSON.stringify({ groups }),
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
            {(['push', 'sms', 'email', 'whatsapp'] as const).map((ch) => (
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

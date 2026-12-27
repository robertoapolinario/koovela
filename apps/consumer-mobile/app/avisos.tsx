/* eslint-disable i18next/no-literal-string */
import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { apiBaseFromHost } from '@koovela/sdk';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;
/** Vaga da fila de espera (spec 014): abre a C17 em vez da avaliação. */
const WAITLIST_SLOT = 'waitlist_slot_available';

interface InboxItem {
  inbox_item_id: string;
  title: string;
  body: string;
  type_code: string;
  /** Só nos pedidos de avaliação (spec 016): termina com o id do atendimento. */
  manage_url?: string | null;
  created_at: string;
  read_at: string | null;
}

/**
 * T023 (spec 011, REQ-NOT-003): Central de avisos do consumidor no app.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (Central de avisos — app).
 */
export default function ConsumerInboxTab() {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadInbox = async () => {
    setLoading(true);
    setError(null);
    try {
      const base = apiBaseFromHost('app.koovela.com', 'https:');
      const res = await fetch(`${base}/v1/consumer/inbox`, { credentials: 'include' });
      if (!res.ok) throw new Error('Falha ao carregar avisos');
      const data = (await res.json()) as { items?: InboxItem[] };
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch {
      setError('Não foi possível carregar seus avisos.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInbox();
  }, []);

  return (
    <SafeAreaView style={s.page} testID="screen-C-avisos">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          Central de avisos
        </Text>
        <Text style={s.subtitle}>
          Acompanhe confirmações, lembretes e atualizações dos seus atendimentos.
        </Text>

        {loading ? (
          <Text style={s.muted}>Carregando avisos...</Text>
        ) : error ? (
          <View style={s.card}>
            <Text style={s.errorText}>{error}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Tentar novamente"
              onPress={() => void loadInbox()}
              style={s.retryBtn}
            >
              <Text style={s.retryText}>Tentar novamente</Text>
            </Pressable>
          </View>
        ) : items.length === 0 ? (
          <View style={s.card}>
            <Text style={s.muted}>Você ainda não tem avisos por aqui.</Text>
          </View>
        ) : (
          items.map((item) => (
            <View
              key={item.inbox_item_id}
              style={[s.card, !item.read_at && s.unreadCard]}
              accessibilityLabel={`${item.title}: ${item.body}`}
            >
              <View style={s.row}>
                <Text style={s.itemTitle}>{item.title}</Text>
                {!item.read_at && <Text style={s.badge}>Novo</Text>}
              </View>
              <Text style={s.itemBody}>{item.body}</Text>
              {item.manage_url ? (
                <Pressable accessibilityRole="button" style={s.retryBtn} onPress={() => router.push(`${item.type_code === WAITLIST_SLOT ? '/waitlist?offer=' : '/review/'}${item.manage_url?.split('/').at(-1) ?? ''}`)}>
                  <Text style={s.retryText}>{t(item.type_code === WAITLIST_SLOT ? 'waitlist.offer_open' : 'review.open')}</Text>
                </Pressable>
              ) : null}
              <Text style={s.itemDate}>
                {new Date(item.created_at).toLocaleString('pt-BR')}
              </Text>
            </View>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 16, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  subtitle: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary, marginBottom: 4 },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  card: {
    backgroundColor: c.surface.card,
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: c.border.default,
    gap: 6,
  },
  unreadCard: { borderColor: c.surface.brand },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  itemTitle: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary, flex: 1 },
  badge: {
    fontSize: 11,
    fontFamily: fontFamilyFor(700),
    color: c.text.brand,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  itemBody: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary },
  itemDate: { fontFamily: fontFamilyFor(400), fontSize: 12, color: c.text.secondary },
  errorText: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.brand },
  retryBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: c.surface.brand,
  },
  retryText: { fontFamily: fontFamilyFor(600), color: c.text['on-brand'], fontSize: 13 },
});

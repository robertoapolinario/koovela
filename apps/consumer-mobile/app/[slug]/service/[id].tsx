import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { getPublicCatalogItem, type PublicCatalogItemDetail } from '@koovela/sdk/catalog';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

/**
 * C05 · Detalhe de serviço, combo ou pacote no app do consumidor (Figma C05; spec 006, T049):
 * fotos, descrição, duração, etapas do combo, regras CDC + pós-CDC de pacote e unidades onde é oferecido.
 */
const c = tokens.color;
const brl = (cents: unknown) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

export default function ServiceDetailScreen() {
  const { slug, id, kind } = useLocalSearchParams<{ slug: string; id: string; kind?: string }>();
  const [item, setItem] = useState<PublicCatalogItemDetail | null>();

  useEffect(() => {
    const itemKind: 'service' | 'combo' | 'package' =
      kind === 'combo' || kind === 'package' ? kind : 'service';
    void getPublicCatalogItem(String(slug), itemKind, String(id))
      .then((r) => setItem(r.status === 200 ? r.data : null))
      .catch(() => setItem(null));
  }, [slug, id, kind]);

  if (item === undefined) return <SafeAreaView style={s.page} testID="screen-C05-loading" />;
  if (item === null) {
    return (
      <SafeAreaView style={s.page} testID="screen-C05-not-found">
        <View style={s.content}>
          <Text style={s.title}>{t('public.unavailable_title')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  const hidePrice = item.price_display === 'never';
  return (
    <SafeAreaView style={s.page} testID="screen-C05">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {item.name}
        </Text>
        <Text style={s.small}>{t('public.duration_min', { min: item.duration_min })}</Text>
        {!hidePrice && item.price ? (
          <Text style={s.rowText} testID="c05-price">
            {item.price_kind === 'from'
              ? t('public.price_from', { value: brl(item.price.amount_cents) })
              : brl(item.price.amount_cents)}
          </Text>
        ) : null}
        {hidePrice ? (
          <Text style={s.small} testID="c05-no-price">
            {t('public.health_no_price')}
          </Text>
        ) : null}
        {item.description ? <Text style={s.rowText}>{item.description}</Text> : null}

        {item.steps && item.steps.length > 0 ? (
          <View style={s.card}>
            <Text style={s.rowText}>{t('public.combo_steps')}</Text>
            {item.steps.map((st) => (
              <Text key={`${st.position}-${st.service_id}`} style={s.small}>
                {st.position + 1}. {st.name} ({t('public.duration_min', { min: st.duration_min })})
              </Text>
            ))}
          </View>
        ) : null}

        {item.sessions ? (
          <View style={s.card}>
            <Text style={s.rowText}>{t('public.refund_policy')}</Text>
            <Text style={s.small}>
              {t('public.sessions_count', { count: item.sessions })} · {t('public.validity_days', { days: item.validity_days ?? 90 })}
            </Text>
            <Text style={s.small}>{t('public.refund_cdc')}</Text>
          </View>
        ) : null}

        <View style={s.card}>
          <Text style={s.rowText}>{t('public.offered_at')}</Text>
          {item.branches.map((br) => (
            <Text key={br.branch_id} style={s.small}>
              {br.name}
            </Text>
          ))}
        </View>

        {item.kind === 'service' || item.kind === 'combo' ? (
          <Pressable
            style={s.bookBtn}
            onPress={() =>
              router.push(
                `/${slug}/book?branch_id=${encodeURIComponent(item.branches[0]?.branch_id ?? '')}&item_kind=${item.kind}&item_id=${item.id}`,
              )
            }
            testID="c05-book-btn"
          >
            <Text style={s.bookBtnText}>{t('appointments.choose_slot')}</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 24, color: c.text.primary },
  rowText: { fontFamily: fontFamilyFor(400), fontSize: 16, color: c.text.primary },
  small: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 18, padding: 16, gap: 6 },
  bookBtn: { backgroundColor: c.surface.brand, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  bookBtnText: { fontFamily: fontFamilyFor(600), color: c.surface.card, fontSize: 16 },
});

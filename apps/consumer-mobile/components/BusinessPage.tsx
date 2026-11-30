import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { getPublicBusiness, recordPageVisit } from '@koovela/sdk/business';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

/**
 * C04 · Página do estabelecimento no app, aberta pelo link universal `koovela.com/{slug}[/{filial}]`
 * (Figma C04; spec 005 US3/US4, T052; REQ-NEG-046/050/052/053/057): nome, categoria, filiais com endereço
 * (ou só o bairro) e horários; saúde sem preço e com o sinal; indisponível com mensagem neutra. A visita
 * conta pela origem do link (`?src`). Serviços e o botão de agendar chegam com as specs 006 e 009.
 */
const c = tokens.color;
type Branch = { branch_id: string; name: string; address_display: string | null; opening_hours_summary: string[] };
type Page = { status: 'published'; name: string; description: string; vertical: { category: string }; price_display: 'public' | 'never'; health_deposit: { amount_cents: bigint | string } | null; branches: Branch[] } | { status: 'unavailable' };
const brl = (amountInCents: bigint) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(amountInCents) / 100);

export function BusinessPage({ slug, branch, src }: { readonly slug: string; readonly branch?: string | undefined; readonly src?: string | undefined }) {
  const [page, setPage] = useState<Page | null>();
  useEffect(() => {
    void getPublicBusiness(slug, branch ? { branch } : undefined).then((r) => setPage(r.status === 200 ? (r.data as unknown as Page) : null));
    const source = src === 'qr' || src === 'link' ? src : 'direct';
    void recordPageVisit(slug, { src: source, ...(branch ? { branch } : {}) }).catch(() => undefined);
  }, [slug, branch, src]);

  if (page === undefined) return <SafeAreaView style={s.page} testID="screen-C04-loading" />;
  if (page === null || page.status !== 'published') {
    return (
      <SafeAreaView style={s.page} testID="screen-C04-unavailable">
        <View style={s.content}>
          <Text accessibilityRole="header" style={s.title}>
            {t('public.unavailable_title')}
          </Text>
          <Text style={s.small}>{t('public.unavailable')}</Text>
        </View>
      </SafeAreaView>
    );
  }
  return (
    <SafeAreaView style={s.page} testID="screen-C04">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {page.name}
        </Text>
        <Text style={s.small}>{page.vertical.category}</Text>
        {page.description ? <Text style={s.rowText}>{page.description}</Text> : null}
        {page.price_display === 'never' ? (
          <Text style={s.small} testID="no-price">
            {t('public.health_no_price')}
          </Text>
        ) : null}
        {page.health_deposit ? (
          <Text style={s.rowText} testID="health-deposit">
            {t('public.health_deposit', { value: brl(BigInt(page.health_deposit.amount_cents)) })}
          </Text>
        ) : null}
        {page.branches.map((b) => (
          <View key={b.branch_id} style={s.card} testID="public-branch">
            <Text style={s.rowText}>{b.name}</Text>
            {b.address_display ? <Text style={s.small}>{b.address_display}</Text> : null}
            {b.opening_hours_summary.map((h) => (
              <Text key={h} style={s.small}>
                {h}
              </Text>
            ))}
          </View>
        ))}
        <Text style={s.small}>{t('public.book_soon')}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontSize: 24, fontWeight: '700', color: c.text.primary },
  rowText: { fontSize: 16, color: c.text.primary },
  small: { fontSize: 14, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 18, padding: 16, gap: 4 },
});

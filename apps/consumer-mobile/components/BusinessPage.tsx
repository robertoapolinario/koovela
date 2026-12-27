import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { getPublicBusiness, recordPageVisit } from '@koovela/sdk/business';
import { getPublicCatalog, type PublicCatalog } from '@koovela/sdk/catalog';
import { listMyBalances } from '@koovela/sdk/payments';
import { getPublicRatings, type PageRatings } from '@koovela/sdk/reviews';
import { listPublicProfessionals, type PublicProfessional } from '@koovela/sdk/workforce';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { BusinessTabs, Rating } from './Reviews.tsx';

/**
 * C04 · Página do estabelecimento no app (Figma C04; specs 005/006, T052/T049):
 * dados públicos, catálogo agrupado com toque para C05, saúde sem preço nem pacotes on_site_only.
 */
const c = tokens.color;
type Branch = { branch_id: string; slug?: string | null; name: string; address_display: string | null; opening_hours_summary: string[] };
type Page = { status: 'published'; name: string; description: string; vertical: { category: string }; price_display: 'public' | 'never'; health_deposit: { amount_cents: bigint | string } | null; branches: Branch[] } | { status: 'unavailable' };
type Balance = {
  readonly account_id: string;
  readonly balance: number;
  readonly reserved?: number | undefined;
  readonly available: number;
  readonly used?: number | undefined;
  readonly package_name?: string | null | undefined;
  readonly expires_at: string | null;
};
const shortDate = (iso: string) => new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));
const brl = (amountInCents: bigint) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(amountInCents) / 100);

export function BusinessPage({ slug, branch, src }: { readonly slug: string; readonly branch?: string | undefined; readonly src?: string | undefined }) {
  const router = useRouter();
  const [page, setPage] = useState<Page | null>();
  const [catalog, setCatalog] = useState<PublicCatalog | null>(null);
  const [professionals, setProfessionals] = useState<PublicProfessional[]>([]);
  // Notas da página (spec 016 US2); onde o estabelecimento não mostra avaliações, nada aparece.
  const [ratings, setRatings] = useState<PageRatings | null>(null);
  // Saldos de sessões do consumidor neste estabelecimento (spec 012 US8, T058); sem sessão, nada aparece.
  const [balances, setBalances] = useState<readonly Balance[]>([]);

  useEffect(() => {
    void getPublicBusiness(slug, branch ? { branch } : undefined).then((r) => setPage(r.status === 200 ? (r.data as unknown as Page) : null));
    void getPublicCatalog(slug)
      .then((r) => (r.status === 200 ? setCatalog(r.data) : undefined))
      .catch(() => undefined);
    void listPublicProfessionals(slug)
      .then((r) => (r.status === 200 && Array.isArray(r.data?.items) ? setProfessionals(r.data.items) : undefined))
      .catch(() => undefined);
    void getPublicRatings(slug)
      .then((r) => setRatings(r.status === 200 && r.data.visible === true ? r.data : null))
      .catch(() => undefined);
    void listMyBalances(slug)
      .then((r) => (r.status === 200 && Array.isArray(r.data?.items) ? setBalances(r.data.items as Balance[]) : undefined))
      .catch(() => undefined);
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
  const branchId = branch ? page.branches.find((b) => b.slug === branch)?.branch_id : undefined;
  const rating = branchId ? (ratings?.branches.find((r) => r.branch_id === branchId) ?? { average: null, count_12m: 0 }) : ratings?.business;
  const hidePrice = page.price_display === 'never' || catalog?.price_display === 'never';
  return (
    <SafeAreaView style={s.page} testID="screen-C04">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {page.name}
        </Text>
        <Text style={s.small}>{page.vertical.category}</Text>
        {ratings ? <Rating rating={rating} few={t('review.public_few')} /> : null}
        {ratings ? <BusinessTabs slug={slug} branch={branch} active="services" /> : null}
        {page.description ? <Text style={s.rowText}>{page.description}</Text> : null}
        {hidePrice ? (
          <Text style={s.small} testID="no-price">
            {t('public.health_no_price')}
          </Text>
        ) : null}
        {page.health_deposit ? (
          <Text style={s.rowText} testID="health-deposit">
            {t('public.health_deposit', { value: brl(BigInt(page.health_deposit.amount_cents)) })}
          </Text>
        ) : null}

        {catalog?.groups?.map((grp) => (
          <View key={grp.name} style={s.contentNoPad}>
            <Text style={s.groupTitle}>{grp.name}</Text>
            {grp.items.map((it) => (
              <Pressable
                key={`${it.kind}-${it.id}`}
                style={s.card}
                testID="public-catalog-item"
                accessibilityRole="button"
                onPress={() => router.push(`/${slug}/service/${it.id}?kind=${it.kind}` as never)}
              >
                <Text style={s.rowText}>{it.name}</Text>
                <Text style={s.small}>
                  {t('public.duration_min', { min: it.duration_min })}
                  {!hidePrice && it.price
                    ? ` · ${it.price_kind === 'from' ? t('public.price_from', { value: brl(BigInt(it.price.amount_cents)) }) : brl(BigInt(it.price.amount_cents))}`
                    : ''}
                </Text>
              </Pressable>
            ))}
          </View>
        ))}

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
        {balances.length > 0 ? (
          <View style={s.card} testID="my-balances">
            <Text style={s.groupTitle}>{t('payments.balances_title')}</Text>
            {balances.map((b) => (
              <View key={b.account_id} style={s.contentNoPad} testID="my-balance">
                <Text style={s.rowText} testID="my-balance-name">
                  {b.package_name?.trim() || t('payments.balances_package_default')}
                </Text>
                <Text style={s.rowText} testID="my-balance-available">
                  {t('payments.balances_available', { available: b.available, balance: b.balance })}
                </Text>
                {typeof b.reserved === 'number' ? (
                  <Text style={s.small} testID="my-balance-reserved">
                    {t('payments.balances_reserved', { count: b.reserved })}
                  </Text>
                ) : null}
                {typeof b.used === 'number' ? (
                  <Text style={s.small} testID="my-balance-used">
                    {t('payments.balances_used', { count: b.used })}
                  </Text>
                ) : null}
                <Text style={s.small} testID="my-balance-expiry">
                  {b.expires_at ? t('payments.balances_expires', { date: shortDate(b.expires_at) }) : t('payments.balances_no_expiry')}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        {professionals.length > 0 ? (
          <View style={s.card}>
            <Text style={s.groupTitle}>{t('workforce.public_team_title')}</Text>
            {professionals.slice(0, 3).map((pro) => (
              <Text key={pro.professional_id} style={s.rowText}>
                {pro.display_name}
              </Text>
            ))}
            <Pressable accessibilityRole="button" onPress={() => router.push(`/${slug}/professionals` as never)}>
              <Text style={s.small}>{t('workforce.public_team_title')}</Text>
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
  contentNoPad: { gap: 8 },
  title: { fontSize: 24, fontWeight: '700', color: c.text.primary },
  groupTitle: { fontSize: 18, fontWeight: '600', color: c.text.primary },
  rowText: { fontSize: 16, color: c.text.primary },
  small: { fontSize: 14, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 18, padding: 16, gap: 4 },
});

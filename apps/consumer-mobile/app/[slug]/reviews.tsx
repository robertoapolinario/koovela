import { tokens } from '@koovela/design-tokens';
import { formatServiceMonth, t } from '@koovela/i18n';
import { getPublicBusiness } from '@koovela/sdk/business';
import { getPublicCatalog } from '@koovela/sdk/catalog';
import { listPublicReviews, type PublicReview, type RatingSummary } from '@koovela/sdk/reviews';
import { listPublicProfessionals } from '@koovela/sdk/workforce';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Icon } from '@koovela/ui-native/icon';
import { Text } from '@koovela/ui-native/text';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { BusinessTabs, Rating, ReviewReply } from '../../components/Reviews.tsx';

const c = tokens.color;
const px = (v: string) => Number.parseFloat(v);
const STARS = [1, 2, 3, 4, 5] as const;

interface Business {
  readonly status: string;
  readonly name: string;
  readonly vertical: { readonly category: string };
  readonly branches: readonly { readonly branch_id: string; readonly slug: string | null; readonly address_display: string | null }[];
}
type Names = Readonly<Record<string, string>>;

const initials = (name: string): string =>
  name.split(/\s+/u).filter(Boolean).slice(0, 2).map((part) => part[0]?.toLocaleUpperCase('pt-BR')).join('');

/** C04 · Aba Avaliações da página do estabelecimento (spec 016 US2; Figma 204:6779; sem nota, 204:6920). */
export default function BusinessReviewsScreen() {
  const params = useLocalSearchParams<{ slug: string; branch?: string }>();
  const slug = String(params.slug);
  const branch = params.branch ? String(params.branch) : undefined;
  const [business, setBusiness] = useState<Business | null>();
  const [names, setNames] = useState<{ readonly items: Names; readonly professionals: Names }>({ items: {}, professionals: {} });
  const [summary, setSummary] = useState<RatingSummary>();
  const [items, setItems] = useState<readonly PublicReview[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const branchId = branch ? business?.branches.find((b) => b.slug === branch)?.branch_id : undefined;

  const load = useCallback(
    async (after: string | null) => {
      setBusy(true);
      setFailed(false);
      const r = await listPublicReviews(slug, { ...(after ? { cursor: after } : {}), ...(branchId ? { branch_id: branchId } : {}) }).catch(() => undefined);
      setBusy(false);
      if (r?.status !== 200) return setFailed(true);
      setSummary(r.data.summary);
      setItems((shown) => (after ? [...shown, ...r.data.items] : r.data.items));
      setCursor(r.data.next_cursor);
    },
    [slug, branchId],
  );

  useEffect(() => {
    void getPublicBusiness(slug, branch ? { branch } : undefined)
      .then((r) => setBusiness(r.status === 200 ? (r.data as unknown as Business) : null))
      .catch(() => setBusiness(null));
    void Promise.all([getPublicCatalog(slug).catch(() => undefined), listPublicProfessionals(slug).catch(() => undefined)]).then(([catalog, team]) =>
      setNames({
        items: catalog?.status === 200 ? Object.fromEntries((catalog.data.groups ?? []).flatMap((g) => g.items.map((it) => [it.id, it.name]))) : {},
        professionals: team?.status === 200 ? Object.fromEntries((team.data.items ?? []).map((p) => [p.professional_id, p.display_name])) : {},
      }),
    );
  }, [slug, branch]);
  useEffect(() => {
    if (business?.status === 'published') void load(null);
  }, [business, load]);

  if (business === undefined) return <SafeAreaView style={s.page} testID="screen-C04-reviews-loading" />;
  if (business?.status !== 'published') {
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
  const address = (branch ? business.branches.find((b) => b.slug === branch) : business.branches[0])?.address_display;
  return (
    <SafeAreaView style={s.page} testID="screen-C04-reviews">
      <ScrollView contentContainerStyle={s.content}>
        <View style={s.card}>
          <View style={s.identity}>
            <View style={s.avatar} accessible={false} importantForAccessibility="no-hide-descendants">
              <Text style={s.avatarText}>{initials(business.name)}</Text>
            </View>
            <View style={s.grow}>
              <Text accessibilityRole="header" style={s.title}>
                {business.name}
              </Text>
              <Text style={s.small}>{business.vertical.category}</Text>
            </View>
          </View>
          <Rating rating={summary} few={t('review.public_few')} />
          {address ? (
            <View style={s.address}>
              <Icon name="map-pin" size={px(tokens.space['4'])} color={c.text.secondary} />
              <Text style={[s.small, s.grow]}>{address}</Text>
            </View>
          ) : null}
        </View>
        <BusinessTabs slug={slug} branch={branch} active="reviews" />

        {summary?.average === null ? (
          <View style={s.card} testID="few-reviews">
            <Text style={s.strong}>{t('review.public_few_title')}</Text>
            <Text style={s.small}>{t('review.public_few_body')}</Text>
          </View>
        ) : null}
        {summary?.average ? <Text style={s.small}>{t('review.public_basis', { count: summary.count_12m })}</Text> : null}

        {items.map((r) => {
          const professional = r.professional_id ? names.professionals[r.professional_id] : undefined;
          const caption = [names.items[r.item_id], professional && t('review.public_with', { name: professional }), formatServiceMonth(r.service_month), r.edited && t('review.public_edited')];
          return (
            <View key={r.review_id} style={s.card} testID="public-review">
              <View style={s.reviewHead}>
                <Text style={[s.strong, s.grow]}>{r.author_display}</Text>
                <View style={s.stars} accessible accessibilityRole="image" accessibilityLabel={t('review.public_item_rating', { count: r.rating })}>
                  {STARS.map((n) => (
                    <Icon key={n} name="star" size={px(tokens.space['4'])} filled color={n <= r.rating ? c.surface.brand : c.border.input} />
                  ))}
                </View>
              </View>
              <Text style={s.body}>{r.comment}</Text>
              <Text style={s.caption}>{caption.filter(Boolean).join(' · ')}</Text>
              {r.reply ? <ReviewReply body={r.reply.body} /> : null}
            </View>
          );
        })}

        {failed ? (
          <Text accessibilityRole="alert" style={s.error}>
            {t('review.public_more_failed')}
          </Text>
        ) : null}
        {cursor || failed ? (
          <Pressable accessibilityRole="button" accessibilityState={{ busy, disabled: busy }} disabled={busy} style={s.more} onPress={() => void load(cursor)}>
            <Text style={s.strong}>{t('review.public_more')}</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: px(tokens.space['5']), gap: px(tokens.space['3']) },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: px(tokens.radius.lg), padding: px(tokens.space['4']), gap: px(tokens.space['2']) },
  identity: { flexDirection: 'row', alignItems: 'center', gap: px(tokens.space['3']) },
  avatar: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: c.surface['brand-subtle'] },
  avatarText: { fontFamily: fontFamilyFor(600), fontSize: 18, color: c.text.brand },
  grow: { flex: 1 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 20, color: c.text.primary },
  strong: { fontFamily: fontFamilyFor(600), fontSize: 16, color: c.text.primary },
  body: { fontFamily: fontFamilyFor(400), fontSize: 16, color: c.text.primary },
  small: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  caption: { fontFamily: fontFamilyFor(500), fontSize: 12, color: c.text.secondary },
  address: { flexDirection: 'row', alignItems: 'center', gap: px(tokens.space['1']) },
  reviewHead: { flexDirection: 'row', alignItems: 'center', gap: px(tokens.space['2']) },
  stars: { flexDirection: 'row', gap: px(tokens.space['1']) },
  error: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.feedback.error.DEFAULT },
  more: { minHeight: px(tokens.size['touch-target']), alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.border.input, borderRadius: px(tokens.radius.pill), backgroundColor: c.surface.card },
});

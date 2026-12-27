import { tokens } from '@koovela/design-tokens';
import { formatAverage, t } from '@koovela/i18n';
import type { RatingSummary } from '@koovela/sdk/reviews';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Icon } from '@koovela/ui-native/icon';
import { Text } from '@koovela/ui-native/text';
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

const c = tokens.color;
const px = (v: string) => Number.parseFloat(v);

/** "★ 4,9 (86)"; com poucas avaliações, o texto de `few`, ou nada. */
export function Rating({ rating, few }: { readonly rating: RatingSummary | undefined; readonly few?: string }) {
  if (!rating) return null;
  if (rating.average === null) return few ? <Text style={s.small}>{few}</Text> : null;
  const average = formatAverage(rating.average);
  return (
    <View style={s.row} accessible accessibilityRole="text" accessibilityLabel={t('review.public_rating_label', { average, count: rating.count_12m })} testID="rating">
      <Icon name="star" size={px(tokens.space['4'])} filled color={c.surface.brand} />
      <Text style={s.small}>{t('review.public_rating', { average, count: rating.count_12m })}</Text>
    </View>
  );
}

/** Resposta do estabelecimento, logo abaixo da avaliação (Figma 204:6779). */
export function ReviewReply({ body }: { readonly body: string }) {
  return (
    <View style={s.reply} testID="review-reply">
      <Text style={s.replyTitle}>{t('review.public_reply')}</Text>
      <Text style={s.replyBody}>{body}</Text>
    </View>
  );
}

type Tab = 'services' | 'team' | 'reviews';

/** Seções da página do estabelecimento (C04, Figma 204:6779): Serviços, Profissionais e Avaliações. */
export function BusinessTabs({ slug, branch, active }: { readonly slug: string; readonly branch?: string | undefined; readonly active: Tab }) {
  const query = branch ? `?branch=${branch}` : '';
  const tabs: readonly [Tab, string][] = [
    ['services', branch ? `/${slug}/${branch}` : `/${slug}`],
    ['team', `/${slug}/professionals`],
    ['reviews', `/${slug}/reviews${query}`],
  ];
  return (
    <View style={s.tabs} accessibilityRole="tablist" accessibilityLabel={t('review.public_tabs')}>
      {tabs.map(([tab, href]) => (
        <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected: tab === active }} style={s.tab} onPress={() => (tab === active ? undefined : router.navigate(href as never))}>
          <Text style={tab === active ? s.tabTextOn : s.tabText}>{t(`review.public_tab_${tab}`)}</Text>
          <View style={[s.underline, tab === active && s.underlineOn]} />
        </Pressable>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: px(tokens.space['1']) },
  small: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  reply: { alignSelf: 'stretch', gap: 2, paddingHorizontal: px(tokens.space['3']), paddingVertical: 10, borderRadius: 12, backgroundColor: c.surface.warm },
  replyTitle: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.text.primary },
  replyBody: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.primary },
  tabs: { flexDirection: 'row', gap: px(tokens.space['5']) },
  tab: { minHeight: px(tokens.size['touch-target']), justifyContent: 'center', gap: px(tokens.space['1']) },
  tabText: { fontFamily: fontFamilyFor(500), fontSize: 14, color: c.text.secondary },
  tabTextOn: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text.primary },
  underline: { width: 28, height: 3, borderRadius: 2, backgroundColor: 'transparent' },
  underlineOn: { backgroundColor: c.surface.brand },
});

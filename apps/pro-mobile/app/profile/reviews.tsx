import { tokens } from '@koovela/design-tokens';
import { formatAverage, formatReviewDay, t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { loadItemNames, type Names } from '@koovela/sdk/names';
import { listTenantReviews, replyToReview, type TeamReview, type TeamReviewPage } from '@koovela/sdk/reviews';
import { getMyProProfile } from '@koovela/sdk/workforce';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Icon } from '@koovela/ui-native/icon';
import { Text } from '@koovela/ui-native/text';
import { Redirect, router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const c = tokens.color;
const px = (v: string) => Number.parseFloat(v);
const STARS = [1, 2, 3, 4, 5] as const;
const REPLY_MAX = 1000;

/** K05 › Minhas avaliações: as dos próprios atendimentos, com a resposta (spec 016 US3, T025; REQ-AVA-021; Figma 204:9623). */
export default function OwnReviewsScreen() {
  return useFlag('engagement.reviews') ? <OwnReviews /> : <Redirect href="/profile" />;
}

function OwnReviews() {
  const [professionalId, setProfessionalId] = useState<string>();
  const [names, setNames] = useState<Names>({});
  const [unanswered, setUnanswered] = useState(false);
  const [page, setPage] = useState<TeamReviewPage>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const turn = useRef(0);

  useEffect(() => {
    void loadItemNames().then(setNames);
  }, []);

  const load = useCallback(
    async (cursor?: string) => {
      const mine = ++turn.current;
      setBusy(true);
      setFailed(false);
      // Quem atende e também gere a unidade alcança mais avaliações; aqui, só as próprias.
      let id = professionalId;
      if (!id) {
        const me = await getMyProProfile().catch(() => undefined);
        if (me?.status === 200) id = me.data.professional_id;
      }
      const r = id ? await listTenantReviews({ professional_id: id, ...(unanswered ? { unanswered: true } : {}), ...(cursor ? { cursor } : {}) }).catch(() => undefined) : undefined;
      if (mine !== turn.current) return;
      setBusy(false);
      if (r?.status !== 200) return setFailed(true);
      setProfessionalId(id);
      setPage((shown) => (cursor && shown ? { ...r.data, items: [...shown.items, ...r.data.items] } : r.data));
    },
    [professionalId, unanswered],
  );
  useEffect(() => {
    void load();
  }, [load]);

  function replied(review: TeamReview) {
    setPage((shown) => {
      if (!shown) return shown;
      const first = shown.items.find((r) => r.review_id === review.review_id)?.reply === null;
      return { ...shown, unanswered_count: shown.unanswered_count - (first ? 1 : 0), items: shown.items.map((r) => (r.review_id === review.review_id ? review : r)) };
    });
  }

  const summary = page?.summary;
  const filters = [
    { label: t('review.team_all'), on: !unanswered, value: false },
    { label: t('review.team_unanswered', { count: page?.unanswered_count ?? 0 }), on: unanswered, value: true },
  ];
  return (
    <SafeAreaView style={s.page} testID="screen-K05-reviews">
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <View style={s.head}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('review.own_back')} style={s.back} onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}>
            <Icon name="arrow-left" size={px(tokens.space['5'])} color={c.text.primary} />
          </Pressable>
          <View style={s.grow}>
            <Text accessibilityRole="header" style={s.title}>
              {t('review.own_title')}
            </Text>
            {summary ? (
              <Text style={s.small}>{summary.average === null ? t('review.public_few_title') : t('review.own_summary', { average: formatAverage(summary.average), count: summary.count_12m })}</Text>
            ) : null}
          </View>
        </View>

        <View style={s.chips}>
          {filters.map((f) => (
            <Pressable key={f.label} accessibilityRole="button" accessibilityState={{ selected: f.on }} style={[s.chip, f.on && s.chipOn]} onPress={() => setUnanswered(f.value)}>
              <Text style={[s.chipText, f.on && s.chipTextOn]}>{f.label}</Text>
            </Pressable>
          ))}
        </View>

        {page?.items.length === 0 ? (
          <View style={s.card}>
            <Text style={s.author}>{t('review.team_empty_title')}</Text>
            <Text style={s.small}>{t('review.team_empty')}</Text>
          </View>
        ) : null}
        {page?.items.map((r) => (
          <OwnReview key={r.review_id} review={r} item={names[r.item_id]} onReplied={replied} />
        ))}

        {failed ? (
          <Text accessibilityRole="alert" style={s.error}>
            {t('review.team_failed')}
          </Text>
        ) : null}
        {failed || page?.next_cursor ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ busy, disabled: busy }}
            disabled={busy}
            style={s.more}
            onPress={() => void load(failed ? undefined : (page?.next_cursor ?? undefined))}
          >
            <Text style={s.author}>{t(failed ? 'review.team_retry' : 'review.public_more')}</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function OwnReview({ review, item, onReplied }: { readonly review: TeamReview; readonly item: string | undefined; readonly onReplied: (r: TeamReview) => void }) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(review.reply?.body ?? '');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { reply } = review;
  const isPrivate = review.state === 'private';
  const disabled = busy || !body.trim();

  async function send() {
    setBusy(true);
    setFailed(false);
    const r = await replyToReview(review.review_id, { body: body.trim() }).catch(() => undefined);
    setBusy(false);
    if (r?.status !== 200) return setFailed(true);
    setEditing(false);
    onReplied({ ...review, reply: r.data });
  }

  return (
    <View style={s.card} testID="own-review">
      <View style={s.head}>
        <Text style={[s.author, s.grow]}>{review.author_display}</Text>
        <View style={s.stars} accessible accessibilityRole="image" accessibilityLabel={t('review.public_item_rating', { count: review.rating })}>
          {STARS.map((n) => (
            <Icon key={n} name="star" size={px(tokens.space['4'])} filled color={n <= review.rating ? c.surface.brand : c.border.input} />
          ))}
        </View>
      </View>
      <Text style={s.caption}>{[item, formatReviewDay(review.created_at), review.edited && t('review.public_edited')].filter(Boolean).join(' · ')}</Text>
      {review.comment ? <Text style={s.body}>{review.comment}</Text> : null}
      {review.tags.length > 0 ? <Text style={s.small}>{review.tags.map((tag) => t(`review.tag_${tag}`)).join(' · ')}</Text> : null}
      {isPrivate ? <Text style={s.small}>{t('review.team_private')}</Text> : null}
      {review.state === 'scheduled' && review.publish_at ? <Text style={s.small}>{t('review.team_scheduled', { date: formatReviewDay(review.publish_at) })}</Text> : null}

      {reply && !editing ? (
        <View style={s.reply} testID="own-reply">
          <Text style={s.body}>{reply.body}</Text>
          {review.can_reply ? (
            <View style={s.head}>
              <Text style={[s.caption, s.grow]}>{t('review.team_reply_until', { date: formatReviewDay(reply.editable_until, { time: true }) })}</Text>
              <Pressable accessibilityRole="button" style={s.link} onPress={() => setEditing(true)}>
                <Text style={s.linkText}>{t('review.team_reply_edit')}</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}

      {review.can_reply && (!reply || editing) ? (
        <>
          <TextInput
            accessibilityLabel={t('review.team_reply_field', { author: review.author_display })}
            placeholder={t(isPrivate ? 'review.team_reply_placeholder_private' : 'review.team_reply_placeholder')}
            placeholderTextColor={c.text.secondary}
            value={body}
            onChangeText={setBody}
            maxLength={REPLY_MAX}
            multiline
            style={s.input}
          />
          <View style={s.head}>
            <Text style={[s.caption, s.grow]}>{t(isPrivate ? 'review.team_reply_private' : 'review.team_reply_public')}</Text>
            <Pressable accessibilityRole="button" accessibilityState={{ busy, disabled }} disabled={disabled} style={[s.send, disabled && s.off]} onPress={() => void send()}>
              <Text style={s.sendText}>{t(editing ? 'review.team_reply_save' : 'review.team_reply')}</Text>
            </Pressable>
          </View>
        </>
      ) : null}
      {failed ? (
        <Text accessibilityRole="alert" style={s.error}>
          {t('review.team_reply_failed')}
        </Text>
      ) : null}
    </View>
  );
}

const TOUCH = px(tokens.size['touch-target']);
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: px(tokens.space['5']), gap: px(tokens.space['3']) },
  head: { flexDirection: 'row', alignItems: 'center', gap: px(tokens.space['3']) },
  grow: { flex: 1 },
  back: { width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default },
  title: { fontFamily: fontFamilyFor(600), fontSize: 24, color: c.text.primary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: px(tokens.space['2']) },
  chip: { minHeight: TOUCH, justifyContent: 'center', paddingHorizontal: px(tokens.space['4']), borderRadius: px(tokens.radius.pill), borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card },
  chipOn: { backgroundColor: c.surface.nav, borderColor: c.surface.nav },
  chipText: { fontFamily: fontFamilyFor(500), fontSize: 12, color: c.text.primary },
  chipTextOn: { color: c.text['on-brand'] },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: px(tokens.radius.lg), padding: px(tokens.space['4']), gap: px(tokens.space['2']) },
  author: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  stars: { flexDirection: 'row', gap: px(tokens.space['1']) },
  caption: { fontFamily: fontFamilyFor(500), fontSize: 12, color: c.text.secondary },
  body: { fontFamily: fontFamilyFor(400), fontSize: 15, color: c.text.primary },
  small: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  reply: { gap: px(tokens.space['1']), padding: px(tokens.space['3']), borderRadius: px(tokens.radius.md), backgroundColor: c.surface.warm },
  link: { minHeight: TOUCH, justifyContent: 'center' },
  linkText: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.text.brand },
  input: { minHeight: TOUCH, borderWidth: 1, borderColor: c.border.input, borderRadius: px(tokens.radius.md), paddingHorizontal: 14, paddingVertical: 12, fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary },
  send: { minHeight: TOUCH, justifyContent: 'center', paddingHorizontal: px(tokens.space['5']), borderRadius: px(tokens.radius.pill), backgroundColor: c.surface.nav },
  off: { opacity: 0.5 },
  sendText: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text['on-brand'] },
  error: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.feedback.error.DEFAULT },
  more: { minHeight: TOUCH, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.border.input, borderRadius: px(tokens.radius.pill), backgroundColor: c.surface.card },
});

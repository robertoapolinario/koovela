import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { getMyAppointment, type Appointment } from '@koovela/sdk/appointments';
import { createReview, editReview, getMyReview, removeReview, type ReviewContext, type ReviewInput, type ReviewTag } from '@koovela/sdk/reviews';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Icon } from '@koovela/ui-native/icon';
import { Text } from '@koovela/ui-native/text';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ReviewReply } from '../../components/Reviews.tsx';

const c = tokens.color;
const px = (v: string) => Number.parseFloat(v);
const STARS = [1, 2, 3, 4, 5] as const;
const COMMENT_MAX = 1000;
const EMPTY = { rating: 0, tags: [] as ReviewTag[], comment: '', show_first_name: true };

type Screen = 'loading' | 'form' | 'login' | 'unavailable' | 'done';
type Outcome = 'sent' | 'saved' | 'removed';

/** "sábado, 28 nov", no fuso da filial, como no quadro. */
function shortDate(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('pt-BR', { timeZone, weekday: 'long', day: 'numeric', month: 'short' }).formatToParts(new Date(iso));
  const p = (type: string) => parts.find((x) => x.type === type)?.value ?? '';
  return `${p('weekday')}, ${p('day')} ${p('month').replace('.', '')}`;
}

const initials = (name: string): string => {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  return `${parts[0]?.[0] ?? ''}${parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : ''}`.toLocaleUpperCase('pt-BR');
};

const close = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/appointments'));

/**
 * C16 · Avaliação pós-atendimento (spec 016, REQ-AVA-001 a 004; Figma 8:513): nota, destaques, comentário e como
 * o nome aparece. Quem já avaliou abre a mesma tela para editar (até 14 dias) ou remover. O título e o serviço vêm
 * da agenda; o que pode ser marcado e quem vai ver vêm das avaliações.
 */
export default function ReviewAppointment() {
  const appointmentId = String(useLocalSearchParams<{ appointmentId: string }>().appointmentId ?? '');
  /** Uma chave por abertura da tela: tocar duas vezes em enviar não cria duas avaliações. */
  const [idempotencyKey] = useState(() => `${appointmentId}-${Date.now()}`);
  const [screen, setScreen] = useState<Screen>('loading');
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [context, setContext] = useState<ReviewContext | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [outcome, setOutcome] = useState<Outcome>('sent');
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [review, appt] = await Promise.all([getMyReview(appointmentId).catch(() => null), getMyAppointment(appointmentId).catch(() => null)]);
    if ((review?.status as number | undefined) === 401) return setScreen('login');
    if (review?.status !== 200 || appt?.status !== 200) return setScreen('unavailable');
    setContext(review.data);
    setAppointment(appt.data);
    const mine = review.data.review;
    if (mine) setForm({ rating: mine.rating, tags: mine.tags, comment: mine.comment ?? '', show_first_name: mine.show_first_name });
    setScreen(review.data.can_review || mine ? 'form' : 'unavailable');
  }, [appointmentId]);
  useEffect(() => {
    void load();
  }, [load]);

  const existing = context?.review ?? null;
  const locked = existing !== null && !context?.can_edit;

  async function run(action: () => Promise<{ status: number; data: unknown }>, done: Outcome) {
    setBusy(true);
    setError(null);
    try {
      const r = await action();
      if ((r.data as { state?: string } | undefined)?.state === 'held') await load();
      else if (r.status < 300) {
        setOutcome(done);
        setScreen('done');
      } else setError((r.data as { detail?: string } | undefined)?.detail ?? t('review.failed'));
    } catch {
      setError(t('review.failed'));
    } finally {
      setBusy(false);
    }
  }
  const input: ReviewInput = { ...form, comment: form.comment.trim() || null };
  const save = () =>
    existing
      ? run(() => editReview(appointmentId, input), 'saved')
      : run(() => createReview(appointmentId, input, { headers: { 'Idempotency-Key': idempotencyKey } }), 'sent');
  const toggle = (tag: ReviewTag) => setForm((f) => ({ ...f, tags: f.tags.includes(tag) ? f.tags.filter((x) => x !== tag) : [...f.tags, tag] }));

  if (screen !== 'form') {
    const blocked = context?.blocked_reason && context.blocked_reason !== 'review.already_reviewed' ? t(`errors.${context.blocked_reason}.detail`) : t('review.unavailable');
    return (
      <Page>
        <View style={s.message} testID={`review-${screen}`}>
          <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={s.title}>
            {screen === 'loading' ? t('review.loading') : screen === 'done' ? t(`review.${outcome}`) : screen === 'login' ? t('review.page_title') : t('review.unavailable_title')}
          </Text>
          {screen === 'login' ? <Text style={s.body}>{t('review.login_needed')}</Text> : null}
          {screen === 'unavailable' ? <Text style={s.body}>{blocked}</Text> : null}
        </View>
        {screen === 'login' ? <Action label={t('review.login')} onPress={() => router.replace('/(auth)/entrar')} /> : null}
        {screen === 'done' || screen === 'unavailable' ? <Action label={t('review.close')} onPress={close} /> : null}
      </Page>
    );
  }

  const professional = appointment?.professional.display_name ?? '';
  const author = form.show_first_name && context?.author_preview ? context.author_preview : t('review.anonymous');
  return (
    <Page>
      <ModerationNotice context={context} />
      <View style={s.head}>
        <View style={s.avatar} accessible={false} importantForAccessibility="no-hide-descendants">
          <Text style={s.avatarText}>{initials(professional)}</Text>
        </View>
        <Text accessibilityRole="header" style={s.title}>
          {t('review.title', { name: professional.split(' ')[0] })}
        </Text>
        <Text style={s.context}>{t('review.context', { service: appointment?.service_name, date: appointment ? shortDate(appointment.start_at, appointment.timezone) : '' })}</Text>
      </View>

      <View style={s.stars} accessibilityRole="radiogroup" accessibilityLabel={t('review.rating')}>
        {STARS.map((n) => (
          <Pressable
            key={n}
            accessibilityRole="radio"
            accessibilityLabel={t('review.stars', { count: n })}
            accessibilityState={{ checked: form.rating === n, disabled: locked }}
            disabled={locked}
            style={s.star}
            onPress={() => setForm({ ...form, rating: n })}
          >
            <Icon name="star" size={px(tokens.size.control.md)} filled={n <= form.rating} color={n <= form.rating ? c.surface.brand : c.border.input} />
          </Pressable>
        ))}
      </View>
      <Text style={s.word} accessibilityLiveRegion="polite">
        {form.rating > 0 ? t(`review.word_${form.rating}`) : ' '}
      </Text>

      <Text style={s.section}>{t('review.highlights')}</Text>
      <View style={s.chips}>
        {(context?.available_tags ?? []).map((tag) => {
          const selected = form.tags.includes(tag);
          return (
            <Pressable
              key={tag}
              accessibilityRole="button"
              accessibilityLabel={t(`review.tag_${tag}`)}
              accessibilityState={{ selected, disabled: locked }}
              disabled={locked}
              style={[s.chip, selected && s.chipOn]}
              onPress={() => toggle(tag)}
            >
              <Text style={[s.chipText, selected && s.chipTextOn]}>{t(`review.tag_${tag}`)}</Text>
            </Pressable>
          );
        })}
      </View>

      <View style={s.comment}>
        <Text style={s.caption}>{t('review.comment')}</Text>
        <TextInput
          accessibilityLabel={t('review.comment')}
          accessibilityHint={t('review.comment_hint')}
          multiline
          maxLength={COMMENT_MAX}
          editable={!locked}
          value={form.comment}
          onChangeText={(comment) => setForm((f) => ({ ...f, comment }))}
          style={s.input}
        />
        <Text style={s.caption}>{t('review.comment_hint')}</Text>
      </View>

      <View style={s.nameRow}>
        <View style={s.nameText}>
          <Text style={s.context}>{t('review.show_first_name')}</Text>
          <Text style={s.caption}>{t(`review.audience_${context?.visibility ?? 'private'}`, { business: appointment?.business?.name ?? '', author })}</Text>
        </View>
        <Switch
          accessibilityLabel={t('review.show_first_name')}
          value={form.show_first_name}
          disabled={locked}
          onValueChange={(show_first_name) => setForm((f) => ({ ...f, show_first_name }))}
          trackColor={{ true: c.surface.nav, false: c.border.input }}
          thumbColor={c.surface.card}
        />
      </View>

      {error ? (
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      ) : null}
      {context?.reply ? <ReviewReply body={context.reply.body} /> : null}
      {existing && context?.can_edit ? <Text style={s.caption}>{t('review.editable_until', { date: shortDate(existing.editable_until, appointment?.timezone ?? 'America/Sao_Paulo') })}</Text> : null}

      {removing ? (
        <>
          <Text style={s.body}>{t('review.remove_confirm')}</Text>
          <Action label={t('review.remove_yes')} disabled={busy} onPress={() => void run(() => removeReview(appointmentId), 'removed')} />
          <Action ghost label={t('review.remove_no')} disabled={busy} onPress={() => setRemoving(false)} />
        </>
      ) : (
        <>
          {locked ? null : <Action label={existing ? t('review.save') : t('review.send')} disabled={busy || form.rating === 0} onPress={() => void save()} />}
          {existing && context?.moderation?.status !== 'removed' ? <Action ghost label={t('review.remove')} disabled={busy} onPress={() => setRemoving(true)} /> : null}
        </>
      )}
    </Page>
  );
}

/** O autor sabe por que a avaliação está retida ou foi removida (REQ-AVA-031 e 033). */
function ModerationNotice({ context }: { readonly context: ReviewContext | null }) {
  const moderation = context?.moderation;
  if (!moderation) return null;
  const held = moderation.status === 'held';
  const why = held ? t(`review.held_${moderation.reason}`) : t('review.moderated_reason', { note: moderation.note });
  const next = held ? t(context.can_edit ? 'review.held_next' : 'review.held_wait') : context.can_edit ? t('review.moderated_next') : '';
  return (
    <View accessibilityRole="alert" style={[s.notice, held ? s.noticeHeld : s.noticeRemoved]}>
      <Text style={s.noticeTitle}>{t(held ? 'review.held_title' : 'review.moderated_title')}</Text>
      <Text style={s.noticeText}>{`${why} ${next}`.trim()}</Text>
    </View>
  );
}

function Page({ children }: { readonly children: ReactNode }) {
  return (
    <SafeAreaView style={s.page} testID="screen-C16">
      <KeyboardAvoidingView style={s.page} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
          <Pressable accessibilityRole="button" accessibilityLabel={t('review.close')} style={s.close} onPress={close}>
            <Icon name="x" size={20} color={c.text.primary} />
          </Pressable>
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Action({ label, onPress, disabled = false, ghost = false }: { readonly label: string; readonly onPress: () => void; readonly disabled?: boolean; readonly ghost?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} style={[s.action, ghost && s.actionGhost, disabled && s.actionOff]} onPress={onPress}>
      <Text style={[s.actionText, ghost && s.actionGhostText, disabled && s.actionOffText]}>{label}</Text>
    </Pressable>
  );
}

const font = (tk: { fontSize: string; fontWeight: number; lineHeight: number }) => ({
  fontFamily: fontFamilyFor(tk.fontWeight),
  fontSize: px(tk.fontSize),
  lineHeight: Math.round(px(tk.fontSize) * tk.lineHeight),
});
type Typo = Parameters<typeof font>[0];
const f = tokens.font as unknown as { title: Record<'1', Typo>; body: Record<'DEFAULT' | 'strong', Typo>; small: Typo; caption: Typo; button: Typo };
const TOUCH = px(tokens.size['touch-target']);

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { flexGrow: 1, gap: px(tokens.space['4']), paddingHorizontal: px(tokens.radius.lg), paddingTop: px(tokens.space['2']), paddingBottom: px(tokens.space['5']) },
  close: { alignSelf: 'flex-end', width: TOUCH, height: TOUCH, borderRadius: px(tokens.radius.pill), borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, alignItems: 'center', justifyContent: 'center' },
  message: { flex: 1, justifyContent: 'center', gap: px(tokens.space['3']) },
  head: { alignItems: 'center', gap: px(tokens.space['2']) },
  avatar: { width: 88, height: 88, borderRadius: px(tokens.radius.pill), backgroundColor: c.surface['brand-subtle'], alignItems: 'center', justifyContent: 'center' },
  avatarText: { ...font(f.title['1']), color: c.text.brand },
  title: { ...font(f.title['1']), color: c.text.primary, textAlign: 'center' },
  body: { ...font(f.body.DEFAULT), color: c.text.primary, textAlign: 'center' },
  notice: { gap: px(tokens.space['1']), padding: px(tokens.space['3']), borderRadius: px(tokens.radius.md), borderWidth: 1 },
  noticeHeld: { backgroundColor: c.feedback.warning.bg, borderColor: c.feedback.warning.DEFAULT },
  noticeRemoved: { backgroundColor: c.feedback.error.bg, borderColor: c.feedback.error.DEFAULT },
  noticeTitle: { ...font(f.body.strong), color: c.text.primary },
  noticeText: { ...font(f.small), color: c.text.primary },
  context: { ...font(f.small), color: c.text.secondary },
  stars: { flexDirection: 'row', justifyContent: 'center', gap: px(tokens.space['1']) },
  star: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  word: { ...font(f.body.strong), color: c.text.brand, textAlign: 'center' },
  section: { ...font(f.body.strong), color: c.text.primary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: px(tokens.space['2']) },
  chip: { minHeight: TOUCH, justifyContent: 'center', paddingHorizontal: px(tokens.radius.md), borderRadius: px(tokens.radius.pill), borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card },
  chipOn: { backgroundColor: c.surface.nav, borderColor: c.surface.nav },
  chipText: { ...font(f.caption), color: c.text.secondary },
  chipTextOn: { color: c.text['on-brand'] },
  comment: { gap: px(tokens.space['1']) },
  caption: { ...font(f.caption), color: c.text.secondary },
  input: { ...font(f.body.DEFAULT), minHeight: 110, padding: px(tokens.space['4']), borderRadius: px(tokens.radius.md), borderWidth: 1, borderColor: c.border.input, backgroundColor: c.surface.card, color: c.text.primary, textAlignVertical: 'top' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: px(tokens.space['3']) },
  nameText: { flex: 1 },
  error: { ...font(f.body.DEFAULT), color: c.feedback.error.fg },
  action: { minHeight: px(tokens.size.control.lg), borderRadius: px(tokens.radius.pill), backgroundColor: c.surface.brand, alignItems: 'center', justifyContent: 'center' },
  actionGhost: { backgroundColor: c.surface.page },
  actionOff: { backgroundColor: tokens.state.disabled.bg },
  actionText: { ...font(f.button), color: c.text['on-brand'] },
  actionGhostText: { color: c.text.brand },
  actionOffText: { color: tokens.state.disabled.fg },
});

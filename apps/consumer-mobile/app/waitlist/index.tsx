import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { getPublicBusiness } from '@koovela/sdk/business';
import { getPublicCatalogItem } from '@koovela/sdk/catalog';
import { getConsumerAvailability } from '@koovela/sdk/scheduling';
import { getOffer, joinWaitlist, leaveWaitlist, listMyWaitlist, type Offer, type WaitlistEntry } from '@koovela/sdk/waitlist';
import { isIdleOffer, offerClosedReason, type OfferClosed } from '@koovela/sdk/waitlist-offer';
import { brDate, DAY_CHOICES, dayWindowOf, describeWaitlistWish, isTime, localIsoDate, parseBrDate, type DayChoice } from '@koovela/sdk/waitlist-period';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Icon } from '@koovela/ui-native/icon';
import { Text } from '@koovela/ui-native/text';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { OfferCard } from '../../src/waitlist/offer-card';

const c = tokens.color;
const px = (v: string) => Number.parseFloat(v);
const back = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/home'));
const newKey = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

type Params = { slug?: string; branch_id?: string; item_kind?: string; item_id?: string; joined?: string; offer?: string };

/**
 * C17 · Fila de espera (spec 014, REQ-FIL-001 a 004; Figma 219:2186 e 8:578). Com o serviço escolhido (vindo da C07),
 * mostra o formulário para entrar na fila; sem ele, as filas em que a pessoa está, com a posição e a saída, e a vaga
 * que abriu para ela (REQ-FIL-013; Figma 219:2275).
 */
export default function Waitlist() {
  const p = useLocalSearchParams<Params>();
  return p.slug && p.branch_id && p.item_id ? (
    <JoinForm slug={p.slug} branchId={p.branch_id} itemKind={p.item_kind === 'combo' ? 'combo' : 'service'} itemId={p.item_id} />
  ) : (
    <MyWaitlist joined={p.joined === '1'} asked={p.offer} />
  );
}

function MyWaitlist({ joined, asked }: { readonly joined: boolean; readonly asked?: string | undefined }) {
  const [screen, setScreen] = useState<'loading' | 'ready' | 'login' | 'error'>('loading');
  const [entries, setEntries] = useState<readonly WaitlistEntry[]>([]);
  const [offers, setOffers] = useState<readonly Offer[]>([]);
  const [closed, setClosed] = useState<{ readonly reason: OfferClosed; readonly idle: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(joined ? t('waitlist.joined') : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await listMyWaitlist().catch(() => null);
    if ((r?.status as number | undefined) === 401) return setScreen('login');
    if (r?.status !== 200) return setScreen('error');
    setEntries(r.data.items);
    setOffers(r.data.offers ?? []);
    setScreen('ready');
  }, []);

  /** A vaga saiu da tela e a pessoa vê o porquê; quem estava na fila continua nela. */
  const closeOffer = useCallback(
    async (reason: OfferClosed | 'dismissed', idle = false) => {
      setError(null);
      setNotice(reason === 'dismissed' ? t(idle ? 'waitlist.idle_dismissed' : 'waitlist.offer_dismissed') : null);
      setClosed(reason === 'dismissed' ? null : { reason, idle });
      await load();
    },
    [load],
  );

  useEffect(() => {
    void load();
    if (!asked) return;
    // Quem veio pelo aviso e chegou tarde precisa saber o que houve com a vaga.
    void getOffer(asked)
      .then((r) => {
        const reason = r.status === 200 ? null : offerClosedReason(r.status, (r.data as { code?: string } | undefined)?.code);
        if (reason) void closeOffer(reason);
      })
      .catch(() => undefined);
  }, [load, asked, closeOffer]);

  async function leave(entry: WaitlistEntry) {
    setBusy(true);
    setNotice(null);
    setError(null);
    const r = await leaveWaitlist(entry.entry_id).catch(() => null);
    // 404: a entrada já tinha saído (venceu ou foi encerrada); a lista nova mostra isso.
    if (r?.status === 204 || r?.status === 404) {
      setNotice(t('waitlist.left'));
      await load();
    } else setError(t('waitlist.failed'));
    setBusy(false);
  }

  return (
    <Page title={t('waitlist.title')}>
      {notice ? (
        <Text accessibilityLiveRegion="polite" style={s.notice}>
          {notice}
        </Text>
      ) : null}
      {closed ? (
        <View accessible accessibilityLiveRegion="polite" style={s.info}>
          <Text style={s.infoTitle}>{t(`waitlist.offer_${closed.reason}`)}</Text>
          {closed.idle ? null : <Text style={s.infoText}>{t('waitlist.offer_still_waiting')}</Text>}
        </View>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      ) : null}
      {screen === 'login' ? (
        <>
          <Text style={s.body}>{t('waitlist.login_needed')}</Text>
          <Action label={t('waitlist.login')} onPress={() => router.replace('/(auth)/entrar')} />
        </>
      ) : (
        <>
          {offers.map((o) => (
            <OfferCard
              key={o.offer_id}
              offer={o}
              onAccepted={(id) => router.replace({ pathname: '/[slug]/book', params: { slug: o.business_slug, appointment_id: id } })}
              onClosed={(reason) => void closeOffer(reason, isIdleOffer(o))}
              onError={setError}
              onLogin={() => router.push('/(auth)/entrar')}
            />
          ))}
          <Text accessibilityRole="header" style={s.section}>
            {t('waitlist.waiting')}
          </Text>
          {screen === 'loading' ? <Text style={s.body}>{t('waitlist.loading')}</Text> : null}
          {screen === 'error' ? (
            <Text accessibilityRole="alert" style={s.error}>
              {t('waitlist.load_failed')}
            </Text>
          ) : null}
          {screen === 'ready' && entries.length === 0 ? <Text style={s.body}>{t('waitlist.empty')}</Text> : null}
          {entries.map((e) => (
            <View key={e.entry_id} style={[s.card, s.row]}>
              <Icon name="bell" size={20} color={c.text.brand} />
              <View style={s.grow}>
                <Text style={s.strong}>{t('waitlist.entry', { item: e.item_name, business: e.business_name })}</Text>
                <Text style={s.caption}>{describeWaitlistWish(e, t)}</Text>
                <Text style={s.caption}>{t('waitlist.position', { position: e.position })}</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('waitlist.leave_named', { item: e.item_name, business: e.business_name })}
                accessibilityState={{ disabled: busy }}
                disabled={busy}
                style={s.leave}
                onPress={() => void leave(e)}
              >
                <Text style={s.leaveText}>{t('waitlist.leave_short')}</Text>
              </Pressable>
            </View>
          ))}
          <Action outline label={t('waitlist.join_other')} onPress={() => router.replace('/(tabs)/home')} />
        </>
      )}
    </Page>
  );
}

interface Target {
  readonly slug: string;
  readonly branchId: string;
  readonly itemKind: 'service' | 'combo';
  readonly itemId: string;
}

function JoinForm({ slug, branchId, itemKind, itemId }: Target) {
  const [names, setNames] = useState<{ readonly item: string; readonly place: string } | null>(null);
  const [professionals, setProfessionals] = useState<readonly { professional_id: string; display_name: string }[]>([]);
  const [professionalId, setProfessionalId] = useState<string | null>(null);
  const [from, setFrom] = useState(() => brDate(localIsoDate()));
  const [to, setTo] = useState(() => brDate(localIsoDate(7)));
  const [day, setDay] = useState<DayChoice>('any');
  const [time, setTime] = useState('');
  /** Uma chave por abertura da tela: tocar duas vezes não cria duas entradas. */
  const [key] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([getPublicBusiness(slug), getPublicCatalogItem(slug, itemKind, itemId)])
      .then(([b, i]) => {
        if (b.status !== 200 || i.status !== 200) return;
        const page = b.data as unknown as { name: string; branches?: { branch_id: string; name: string }[] };
        const branch = page.branches?.find((x) => x.branch_id === branchId)?.name;
        setNames({ item: i.data.name, place: branch ? t('waitlist.place', { item: page.name, branch }) : page.name });
      })
      .catch(() => undefined);
    void getConsumerAvailability(slug, { branch_id: branchId, item_kind: itemKind, item_id: itemId, from: localIsoDate(), days: 1 })
      .then((r) => {
        if (r.status === 200) setProfessionals((r.data as unknown as { professionals?: { professional_id: string; display_name: string }[] }).professionals ?? []);
      })
      .catch(() => undefined);
  }, [slug, branchId, itemKind, itemId]);

  async function submit() {
    const periodFrom = parseBrDate(from);
    const periodTo = parseBrDate(to);
    if (!periodFrom || !periodTo) return setError(t('waitlist.invalid_date'));
    if (day === 'exact' && !isTime(time)) return setError(t('waitlist.invalid_time'));
    setBusy(true);
    setError(null);
    try {
      const r = await joinWaitlist(
        slug,
        { branch_id: branchId, item_kind: itemKind, item_id: itemId, professional_id: professionalId, period_from: periodFrom, period_to: periodTo, day_window: dayWindowOf(day, time) },
        { headers: { 'Idempotency-Key': key } },
      );
      if (r.status === 201) router.replace('/waitlist?joined=1');
      else if ((r.status as number) === 401) router.push('/(auth)/entrar');
      else setError((r.data as { detail?: string } | undefined)?.detail ?? t('waitlist.failed'));
    } catch {
      setError(t('waitlist.failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title={t('waitlist.join')}>
      <Text style={s.body}>{t('waitlist.intro')}</Text>
      {names ? (
        <View style={s.card}>
          <Text style={s.strong}>{names.item}</Text>
          <Text style={s.caption}>{names.place}</Text>
        </View>
      ) : null}
      <Text style={s.section}>{t('waitlist.who')}</Text>
      <View style={s.chips}>
        {[{ professional_id: null, display_name: t('waitlist.anyone') }, ...professionals].map((p) => (
          <Choice key={p.professional_id ?? 'any'} label={p.display_name} selected={professionalId === p.professional_id} onPress={() => setProfessionalId(p.professional_id)} />
        ))}
      </View>
      <View style={s.dates}>
        <Input label={t('waitlist.from')} value={from} onChangeText={setFrom} maxLength={10} />
        <Input label={t('waitlist.to')} value={to} onChangeText={setTo} maxLength={10} />
      </View>
      <Text style={s.caption}>{t('waitlist.max_days')}</Text>
      <Text style={s.section}>{t('waitlist.day_part')}</Text>
      <View style={s.chips}>
        {DAY_CHOICES.map((d) => (
          <Choice key={d} label={t(`waitlist.day_${d}`)} selected={day === d} onPress={() => setDay(d)} />
        ))}
      </View>
      {day === 'exact' ? (
        <View style={s.dates}>
          <Input label={t('waitlist.exact_time')} value={time} onChangeText={setTime} maxLength={5} />
        </View>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      ) : null}
      <Action label={t('waitlist.join')} disabled={busy} onPress={() => void submit()} />
    </Page>
  );
}

function Page({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <SafeAreaView style={s.page} testID="screen-C17">
      <KeyboardAvoidingView style={s.page} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
          <View style={s.row}>
            <Pressable accessibilityRole="button" accessibilityLabel={t('common.back')} style={s.back} onPress={back}>
              <Icon name="arrow-left" size={20} color={c.text.primary} />
            </Pressable>
            <Text accessibilityRole="header" style={s.title}>
              {title}
            </Text>
          </View>
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Choice({ label, selected, onPress }: { readonly label: string; readonly selected: boolean; readonly onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }} style={[s.chip, selected && s.chipOn]} onPress={onPress}>
      <Text style={[s.chipText, selected && s.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

function Input({ label, value, onChangeText, maxLength }: { readonly label: string; readonly value: string; readonly onChangeText: (v: string) => void; readonly maxLength: number }) {
  return (
    <View style={s.grow}>
      <Text style={s.caption}>{label}</Text>
      <TextInput accessibilityLabel={label} keyboardType="numbers-and-punctuation" maxLength={maxLength} value={value} onChangeText={onChangeText} style={s.input} />
    </View>
  );
}

function Action({ label, onPress, disabled = false, outline = false }: { readonly label: string; readonly onPress: () => void; readonly disabled?: boolean; readonly outline?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} style={[s.action, outline && s.actionOutline, disabled && s.actionOff]} onPress={onPress}>
      <Text style={[s.actionText, outline && s.actionOutlineText, disabled && s.actionOffText]}>{label}</Text>
    </Pressable>
  );
}

const font = (tk: { fontSize: string; fontWeight: number; lineHeight: number }) => ({
  fontFamily: fontFamilyFor(tk.fontWeight),
  fontSize: px(tk.fontSize),
  lineHeight: Math.round(px(tk.fontSize) * tk.lineHeight),
});
type Typo = Parameters<typeof font>[0];
const f = tokens.font as unknown as { title: Record<'1', Typo>; body: Record<'DEFAULT' | 'strong', Typo>; caption: Typo; button: Typo };
const TOUCH = px(tokens.size['touch-target']);

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { flexGrow: 1, gap: px(tokens.space['4']), paddingHorizontal: px(tokens.radius.lg), paddingTop: px(tokens.space['2']), paddingBottom: px(tokens.space['5']) },
  row: { flexDirection: 'row', alignItems: 'center', gap: px(tokens.space['3']) },
  grow: { flex: 1, gap: px(tokens.space['1']) },
  back: { width: TOUCH, height: TOUCH, borderRadius: px(tokens.radius.pill), borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, alignItems: 'center', justifyContent: 'center' },
  title: { ...font(f.title['1']), color: c.text.primary, flex: 1 },
  section: { ...font(f.body.strong), color: c.text.primary },
  strong: { ...font(f.body.strong), color: c.text.primary },
  body: { ...font(f.body.DEFAULT), color: c.text.secondary },
  caption: { ...font(f.caption), color: c.text.secondary },
  notice: { ...font(f.body.DEFAULT), color: c.text.primary, backgroundColor: c.feedback.success.bg, borderRadius: px(tokens.radius.md), padding: px(tokens.space['3']) },
  info: { gap: px(tokens.space['1']), backgroundColor: c.feedback.info.bg, borderRadius: px(tokens.radius.md), padding: px(tokens.space['4']) },
  infoTitle: { ...font(f.body.strong), color: c.feedback.info.fg },
  infoText: { ...font(f.caption), color: c.feedback.info.fg },
  error: { ...font(f.body.DEFAULT), color: c.feedback.error.fg },
  card: { padding: px(tokens.space['4']), borderRadius: px(tokens.radius.lg), borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card },
  leave: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  leaveText: { ...font(f.button), color: c.text.brand },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: px(tokens.space['2']) },
  chip: { minHeight: TOUCH, justifyContent: 'center', paddingHorizontal: px(tokens.radius.md), borderRadius: px(tokens.radius.pill), borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card },
  chipOn: { backgroundColor: c.surface.nav, borderColor: c.surface.nav },
  chipText: { ...font(f.caption), color: c.text.secondary },
  chipTextOn: { color: c.text['on-brand'] },
  dates: { flexDirection: 'row', gap: px(tokens.space['3']) },
  input: { ...font(f.body.DEFAULT), minHeight: px(tokens.size.control.lg), paddingHorizontal: px(tokens.space['4']), borderRadius: px(tokens.radius.md), borderWidth: 1, borderColor: c.border.input, backgroundColor: c.surface.card, color: c.text.primary },
  action: { minHeight: px(tokens.size.control.lg), borderRadius: px(tokens.radius.pill), backgroundColor: c.surface.brand, alignItems: 'center', justifyContent: 'center' },
  actionOutline: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.input },
  actionOff: { backgroundColor: tokens.state.disabled.bg },
  actionText: { ...font(f.button), color: c.text['on-brand'] },
  actionOutlineText: { color: c.text.primary },
  actionOffText: { color: tokens.state.disabled.fg },
});

import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { formatCountdown } from '@koovela/sdk/otp';
import { acceptOffer, dismissOffer, type Offer } from '@koovela/sdk/waitlist';
import { offerClosedReason, offerDeposit, offerSecondsLeft, offerStart, offerSummary, type OfferClosed } from '@koovela/sdk/waitlist-offer';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Icon } from '@koovela/ui-native/icon';
import { Text } from '@koovela/ui-native/text';

interface Props {
  readonly offer: Offer;
  readonly onAccepted: (appointmentId: string) => void;
  readonly onClosed: (reason: OfferClosed | 'dismissed') => void;
  readonly onError: (message: string) => void;
  readonly onLogin: () => void;
}

/** Vaga aberta para quem está na fila (C17, Figma 219:2275): até três horários, o prazo e a escolha. */
export function OfferCard({ offer, onAccepted, onClosed, onError, onLogin }: Props) {
  const [choice, setChoice] = useState(offer.options[0]?.start_at ?? '');
  const [secondsLeft, setSecondsLeft] = useState(() => offerSecondsLeft(offer));
  const [busy, setBusy] = useState(false);
  /** Uma chave por horário: tocar duas vezes não abre duas reservas. */
  const keys = useRef(new Map<string, string>());
  const closed = useRef(onClosed);
  useEffect(() => {
    closed.current = onClosed;
  }, [onClosed]);

  useEffect(() => {
    const timer = setInterval(() => {
      const left = offerSecondsLeft(offer);
      setSecondsLeft(left);
      if (left > 0) return;
      clearInterval(timer);
      closed.current('expired');
    }, 1000);
    return () => clearInterval(timer);
  }, [offer]);

  function refused(status: number, data: unknown) {
    const problem = data as { code?: string; detail?: string } | undefined;
    const reason = offerClosedReason(status, problem?.code);
    if (reason) onClosed(reason);
    else if (status === 401) onLogin();
    else onError(problem?.detail ?? t('waitlist.failed'));
  }

  async function accept() {
    setBusy(true);
    const key = keys.current.get(choice) ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    keys.current.set(choice, key);
    const r = await acceptOffer(offer.offer_id, { start_at: choice, channel: 'consumer_app' }, { headers: { 'Idempotency-Key': key } }).catch(() => null);
    setBusy(false);
    if (r?.status === 201) onAccepted(r.data.appointment_id);
    else if (r) refused(r.status, r.data);
    else onError(t('waitlist.failed'));
  }

  async function dismiss() {
    setBusy(true);
    const r = await dismissOffer(offer.offer_id).catch(() => null);
    setBusy(false);
    if (r?.status === 204) onClosed('dismissed');
    else if (r) refused(r.status, r.data);
    else onError(t('waitlist.failed'));
  }

  const deposit = offerDeposit(offer);
  const time = formatCountdown(secondsLeft);
  return (
    <View style={s.card} testID="c17-offer">
      <View style={s.row}>
        <Icon name="sparkle" size={20} color={c.text['on-brand']} />
        <Text accessibilityRole="header" style={[s.strong, s.grow]}>
          {t('waitlist.offer_title', { count: offer.options.length })}
        </Text>
        <View style={s.pill} accessible accessibilityRole="timer" accessibilityLabel={t('waitlist.offer_expires', { time })}>
          <Text style={s.small}>{time}</Text>
        </View>
      </View>
      <Text style={s.small}>{offerSummary(offer)}</Text>
      <View style={s.options} accessibilityRole="radiogroup" accessibilityLabel={t('waitlist.offer_options')}>
        {offer.options.map((o) => {
          const start = offerStart(o, offer.timezone);
          const who = t('waitlist.with', { name: o.professional_name });
          const checked = choice === o.start_at;
          return (
            <Pressable key={o.offer_id} accessibilityRole="radio" accessibilityLabel={`${start}, ${who}`} accessibilityState={{ checked, disabled: busy }} disabled={busy} style={[s.option, checked && s.optionOn]} onPress={() => setChoice(o.start_at)}>
              <View style={[s.radio, checked && s.radioOn]} />
              <View style={s.grow}>
                <Text style={s.optionTitle}>{start}</Text>
                <Text style={s.optionText}>{who}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
      {deposit ? <Text style={s.small}>{t('waitlist.offer_deposit', { value: deposit })}</Text> : null}
      <View style={s.row}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('waitlist.offer_dismiss')} accessibilityState={{ disabled: busy }} disabled={busy} style={[s.button, s.dismiss]} onPress={() => void dismiss()}>
          <Text style={s.dismissText}>{t('waitlist.offer_dismiss')}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={t('waitlist.offer_accept')} accessibilityState={{ disabled: busy }} disabled={busy} style={[s.button, s.accept]} onPress={() => void accept()}>
          <Text style={s.acceptText}>{t('waitlist.offer_accept')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const c = tokens.color;
const px = (v: string) => Number.parseFloat(v);
type Typo = { fontSize: string; fontWeight: number; lineHeight: number };
const font = (tk: Typo) => ({ fontFamily: fontFamilyFor(tk.fontWeight), fontSize: px(tk.fontSize), lineHeight: Math.round(px(tk.fontSize) * tk.lineHeight) });
const f = tokens.font as unknown as { body: Record<'strong', Typo>; caption: Typo; button: Typo };

const s = StyleSheet.create({
  card: { gap: px(tokens.space['3']), padding: px(tokens.radius.lg), borderRadius: px(tokens.radius.lg), backgroundColor: c.surface.nav },
  row: { flexDirection: 'row', alignItems: 'center', gap: px(tokens.space['3']) },
  grow: { flex: 1 },
  strong: { ...font(f.body.strong), color: c.text['on-brand'] },
  small: { ...font(f.caption), color: c.text['on-brand'] },
  pill: { paddingHorizontal: px(tokens.space['2']), paddingVertical: px(tokens.space['1']), borderRadius: px(tokens.radius.pill), backgroundColor: c.surface.brand },
  options: { gap: px(tokens.space['3']) },
  option: { flexDirection: 'row', alignItems: 'center', gap: px(tokens.space['3']), padding: px(tokens.space['3']), borderRadius: px(tokens.radius.md), borderWidth: 2, borderColor: c.surface.card, backgroundColor: c.surface.card },
  optionOn: { borderColor: c.surface.brand },
  optionTitle: { ...font(f.body.strong), color: c.text.primary },
  optionText: { ...font(f.caption), color: c.text.secondary },
  radio: { width: 18, height: 18, borderRadius: px(tokens.radius.pill), borderWidth: 1.5, borderColor: c.border.input },
  radioOn: { borderWidth: 6, borderColor: c.surface.brand },
  button: { flex: 1, minHeight: px(tokens.size['touch-target']), borderRadius: px(tokens.radius.pill), alignItems: 'center', justifyContent: 'center' },
  accept: { backgroundColor: c.surface.brand },
  acceptText: { ...font(f.button), color: c.text['on-brand'] },
  dismiss: { backgroundColor: c.surface.card },
  dismissText: { ...font(f.button), color: c.text.primary },
});

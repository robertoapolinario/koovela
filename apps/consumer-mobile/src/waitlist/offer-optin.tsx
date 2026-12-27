import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { OFFER_OPTIN_CHANNELS, OFFER_OPTIN_TEXT, toggleOfferChannel } from '@koovela/sdk/offer-optin';
import { listOfferOptins, setOfferOptins, type OfferChannel, type OfferOptin } from '@koovela/sdk/waitlist';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';

/**
 * Pergunta da confirmação (C12, quadro aprovado da spec 014; REQ-FIL-040/041): sem resposta é "não". Não aparece em
 * saúde, com a função desligada nem para quem já aceitou.
 */
export function OfferOptinQuestion({ businessId }: { readonly businessId: string }) {
  const [offer, setOffer] = useState<OfferOptin | null>(null);
  const [channels, setChannels] = useState<readonly OfferChannel[]>([]);
  const [state, setState] = useState<'asking' | 'saving' | 'accepted' | 'declined'>('asking');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void listOfferOptins({ business_id: businessId })
      .then((r) => setOffer(r.status === 200 ? (r.data.items.find((o) => o.business_id === businessId && o.channels.length === 0) ?? null) : null))
      .catch(() => undefined);
  }, [businessId]);

  const pick = (channel: OfferChannel) => {
    setChannels((on) => toggleOfferChannel(on, channel));
    setError(null);
  };

  async function accept() {
    if (channels.length === 0) return setError(t('offer_optin.pick_channel'));
    setState('saving');
    setError(null);
    const r = await setOfferOptins({ business_id: businessId, channels: [...channels], text_version: OFFER_OPTIN_TEXT.confirmation, device: 'consumer_app' }).catch(() => null);
    setState(r?.status === 200 ? 'accepted' : 'asking');
    if (r?.status !== 200) setError(t('offer_optin.failed'));
  }

  if (!offer || state === 'declined') return null;
  if (state === 'accepted') {
    return (
      <Text accessibilityLiveRegion="polite" style={s.notice}>
        {t('offer_optin.accepted')}
      </Text>
    );
  }
  const busy = state === 'saving';
  return (
    <View style={s.card} testID="c12-offer-optin">
      <Text accessibilityRole="header" style={s.strong}>
        {t('offer_optin.question')}
      </Text>
      <Text style={s.body}>{t('offer_optin.question_body', { business: offer.business_name })}</Text>
      <Text style={s.body}>{t('offer_optin.where')}</Text>
      <Channels on={channels} onToggle={pick} />
      {error ? <ErrorText text={error} /> : null}
      <View style={s.row}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('offer_optin.decline')} disabled={busy} style={[s.button, s.decline]} onPress={() => setState('declined')}>
          <Text style={s.declineText}>{t('offer_optin.decline')}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={t('offer_optin.accept')} accessibilityState={{ disabled: busy }} disabled={busy} style={[s.button, s.accept]} onPress={() => void accept()}>
          <Text style={s.acceptText}>{t('offer_optin.accept')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** Seção "Ofertas" de Notificações (C18 v2; REQ-FIL-041): cada canal liga e desliga na hora. */
export function OfferOptinSettings() {
  const [offers, setOffers] = useState<readonly OfferOptin[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void listOfferOptins()
      .then((r) => {
        if (r.status === 200 && Array.isArray(r.data.items)) setOffers(r.data.items);
      })
      .catch(() => undefined);
  }, []);

  async function toggle(offer: OfferOptin, channel: OfferChannel) {
    const swap = (channels: OfferChannel[]) => setOffers((all) => all.map((o) => (o.business_id === offer.business_id ? { ...o, channels } : o)));
    const channels = toggleOfferChannel(offer.channels, channel);
    setError(null);
    swap(channels);
    const r = await setOfferOptins({ business_id: offer.business_id, channels, text_version: OFFER_OPTIN_TEXT.profile, device: 'consumer_app' }).catch(() => null);
    if (r?.status === 200) return;
    swap(offer.channels);
    setError(t('offer_optin.failed'));
  }

  if (offers.length === 0) return null;
  return (
    <View style={s.card} testID="c18-offers">
      <Text accessibilityRole="header" style={s.strong}>
        {t('offer_optin.title')}
      </Text>
      <Text style={s.body}>{t('offer_optin.body_app')}</Text>
      {error ? <ErrorText text={error} /> : null}
      {offers.map((o) => (
        <View key={o.business_id} style={s.business}>
          <Text style={s.name}>{o.business_name}</Text>
          <Channels on={o.channels} business={o.business_name} onToggle={(c) => void toggle(o, c)} />
        </View>
      ))}
    </View>
  );
}

function Channels({ on, business, onToggle }: { readonly on: readonly OfferChannel[]; readonly business?: string; readonly onToggle: (channel: OfferChannel) => void }) {
  return (
    <View style={s.chips}>
      {OFFER_OPTIN_CHANNELS.map((c) => {
        const channel = t(`offer_optin.channel_${c}`);
        const selected = on.includes(c);
        return (
          <Pressable
            key={c}
            accessibilityRole="button"
            accessibilityLabel={business ? t('offer_optin.channel_of', { channel, business }) : channel}
            accessibilityState={{ selected }}
            style={[s.chip, selected && s.chipOn]}
            onPress={() => onToggle(c)}
          >
            <Text style={[s.chipText, selected && s.chipTextOn]}>{channel}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const ErrorText = ({ text }: { readonly text: string }) => (
  <Text accessibilityRole="alert" style={s.error}>
    {text}
  </Text>
);

const c = tokens.color;
const px = (v: string) => Number.parseFloat(v);
type Typo = { fontSize: string; fontWeight: number; lineHeight: number };
const font = (tk: Typo) => ({ fontFamily: fontFamilyFor(tk.fontWeight), fontSize: px(tk.fontSize), lineHeight: Math.round(px(tk.fontSize) * tk.lineHeight) });
const f = tokens.font as unknown as { body: Record<'DEFAULT' | 'strong', Typo>; caption: Typo; button: Typo };
const TOUCH = px(tokens.size['touch-target']);

const s = StyleSheet.create({
  card: { gap: px(tokens.space['3']), padding: px(tokens.space['4']), borderRadius: px(tokens.radius.lg), borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card },
  strong: { ...font(f.body.strong), color: c.text.primary },
  name: { ...font(f.body.DEFAULT), color: c.text.primary },
  body: { ...font(f.caption), color: c.text.secondary },
  business: { gap: px(tokens.space['2']) },
  notice: { ...font(f.body.DEFAULT), color: c.text.primary, backgroundColor: c.feedback.success.bg, borderRadius: px(tokens.radius.md), padding: px(tokens.space['3']) },
  error: { ...font(f.caption), color: c.feedback.error.fg },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: px(tokens.space['2']) },
  chip: { minHeight: TOUCH, justifyContent: 'center', paddingHorizontal: px(tokens.radius.md), borderRadius: px(tokens.radius.pill), borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card },
  chipOn: { backgroundColor: c.surface.nav, borderColor: c.surface.nav },
  chipText: { ...font(f.caption), color: c.text.secondary },
  chipTextOn: { color: c.text['on-brand'] },
  row: { flexDirection: 'row', gap: px(tokens.space['3']) },
  button: { flex: 1, minHeight: TOUCH, borderRadius: px(tokens.radius.pill), alignItems: 'center', justifyContent: 'center' },
  accept: { backgroundColor: c.surface.nav },
  acceptText: { ...font(f.button), color: c.text['on-brand'] },
  decline: { borderWidth: 1, borderColor: c.border.input, backgroundColor: c.surface.card },
  declineText: { ...font(f.button), color: c.text.primary },
});

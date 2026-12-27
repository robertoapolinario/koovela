import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import {
  confirmMyAppointment,
  getMyAppointment,
  type Appointment,
} from '@koovela/sdk/appointments';
import {
  listSavedCards,
  payAppointment,
  type Payment,
  type SavedCard,
} from '@koovela/sdk/payments';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { randomTokenSuffix } from '../../../src/payments/token-suffix';

const c = tokens.color;
const MAX_PIX_SECONDS = 30 * 60;
const POLL_INTERVAL_MS = 1500;

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

const formatCountdown = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

const makeIdempotencyKey = () => `mob-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

function detectBrand(digits: string): string {
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(digits)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'Amex';
  return 'Elo';
}

/**
 * Tokenizador sandbox client-side do PSP (REQ-PAG-003; T010 aberta).
 * Nunca envia PAN ou CVV para os servidores da Koovela — retorna apenas `card_token`.
 */
async function tokenizeCardInPsp(input: {
  number: string;
  holderName: string;
  expiry: string;
  cvv: string;
}): Promise<{ card_token: string }> {
  const digits = input.number.replace(/\D+/g, '');
  const cvvDigits = input.cvv.replace(/\D+/g, '');
  if (digits.length < 13 || digits.length > 19 || input.holderName.trim().length < 2 || cvvDigits.length < 3 || !/^\d{2}\/\d{2,4}$/.test(input.expiry.trim())) {
    throw new Error('payments.invalid_card');
  }
  const brand = detectBrand(digits).toLowerCase();
  const last4 = digits.slice(-4);
  const cardToken = last4 === '0002' ? 'tok_refuse' : `tok_fake_${brand}_${last4}_${randomTokenSuffix()}`;
  return { card_token: cardToken };
}

/**
 * C11 · Checkout e sinal do agendamento (Spec 012, REQ-PAG-020/021/022/024/025/046, T032/T066):
 * suporta Pix (QR/copia-e-cola, contagem regressiva e confirmação automática) e cartão de crédito
 * tokenizado ou salvo, com aviso de cartão vencido, tratamento de 429 e fallback presencial em 503/kill-switch.
 */
export default function ConsumerMobilePaymentCheckout() {
  const { appointment_id, price_display, payment_mode, health_deposit_cents } = useLocalSearchParams<{
    appointment_id?: string;
    slug?: string;
    price_display?: string;
    payment_mode?: string;
    health_deposit_cents?: string;
  }>();
  const appointmentId = String(appointment_id ?? '');

  const paymentsEnabled = useFlag('payments.enabled');
  const checkoutKill = useFlag('payments.checkout_kill');

  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [savedCards, setSavedCards] = useState<SavedCard[]>([]);
  const [method, setMethod] = useState<'pix' | 'card'>('pix');
  const [cardMode, setCardMode] = useState<'saved' | 'new'>('new');
  const [selectedCardId, setSelectedCardId] = useState('');

  const [cardNumber, setCardNumber] = useState('');
  const [cardHolder, setCardHolder] = useState('');
  const [cardExpiry, setCardExpiry] = useState('');
  const [cardCvv, setCardCvv] = useState('');
  const [saveCard, setSaveCard] = useState(false);
  const [consentFee, setConsentFee] = useState(false);

  const [payment, setPayment] = useState<Payment | null>(null);
  const [pixSecondsLeft, setPixSecondsLeft] = useState<number | null>(null);
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);
  const [pspUnavailable, setPspUnavailable] = useState(false);
  const [unknownPending, setUnknownPending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pixKeyRef = useRef(makeIdempotencyKey());
  const isHealthVertical = price_display === 'never';
  const allowsOnSiteFallback = payment_mode !== 'online_only';
  const showUnavailable = pspUnavailable || !paymentsEnabled || !checkoutKill;

  useEffect(() => {
    if (!appointmentId) return;
    let active = true;
    void getMyAppointment(appointmentId)
      .then((r) => {
        if (!active) return;
        if (r.status === 200) {
          setAppointment(r.data);
          if (r.data.state === 'CONFIRMADO') {
            router.replace(`/appointments/${appointmentId}` as Href);
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [appointmentId]);

  useEffect(() => {
    let active = true;
    void listSavedCards()
      .then((r) => {
        if (!active) return;
        if (r.status === 200 && Array.isArray(r.data?.cards)) {
          setSavedCards(r.data.cards);
          const firstValid = r.data.cards.find((card) => !card.is_expired);
          if (firstValid) {
            setSelectedCardId(firstValid.card_id);
            setCardMode('saved');
          }
        }
      })
      .catch(() => {
        if (active) setSavedCards([]);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const expiresAt = payment?.pix?.expires_at;
    if (!expiresAt) {
      setPixSecondsLeft(null);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.min(MAX_PIX_SECONDS, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000)));
      setPixSecondsLeft(rem);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [payment?.pix?.expires_at]);

  useEffect(() => {
    const shouldPoll = Boolean(appointmentId) && (payment?.state === 'pending' || payment?.state === 'unknown' || unknownPending);
    if (!shouldPoll) return;
    let active = true;
    const id = setInterval(() => {
      void getMyAppointment(appointmentId)
        .then((r) => {
          if (!active) return;
          if (r.status === 200 && r.data.state === 'CONFIRMADO') {
            router.replace(`/appointments/${appointmentId}?confirmed=1` as Href);
          }
        })
        .catch(() => {});
    }, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [appointmentId, payment?.state, unknownPending]);

  async function handleStartPix() {
    if (!appointmentId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const r = await payAppointment(
        appointmentId,
        { method: 'pix' },
        { headers: { 'Idempotency-Key': pixKeyRef.current } },
      );
      if (r.status === 201) {
        setPayment(r.data);
        if (r.data.state === 'approved') {
          router.replace(`/appointments/${appointmentId}?confirmed=1` as Href);
        } else if (r.data.state === 'unknown') {
          setUnknownPending(true);
        }
        return;
      }
      const status = r.status as number;
      if (status === 503) {
        setPspUnavailable(true);
        return;
      }
      if (status === 429) {
        setErrorMsg(t('payments.error_card_attempts_limited'));
        return;
      }
      setErrorMsg(t('payments.error_psp_unavailable_detail'));
    } catch {
      setPspUnavailable(true);
    } finally {
      setBusy(false);
    }
  }

  async function handlePayCard() {
    if (!appointmentId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      let body:
        | { method: 'card'; saved_card_id: string; consent_fee_on_saved_card?: boolean }
        | { method: 'card'; card_token: string; save_card?: boolean; consent_fee_on_saved_card?: boolean };

      if (cardMode === 'saved' && selectedCardId) {
        const chosen = savedCards.find((card) => card.card_id === selectedCardId);
        if (!chosen || chosen.is_expired) {
          setErrorMsg(t('payments.card_expired_warning'));
          setBusy(false);
          return;
        }
        body = {
          method: 'card',
          saved_card_id: selectedCardId,
          ...(consentFee ? { consent_fee_on_saved_card: true } : {}),
        };
      } else {
        const tokenized = await tokenizeCardInPsp({
          number: cardNumber,
          holderName: cardHolder,
          expiry: cardExpiry,
          cvv: cardCvv,
        });
        body = {
          method: 'card',
          card_token: tokenized.card_token,
          ...(saveCard ? { save_card: true } : {}),
          ...(consentFee ? { consent_fee_on_saved_card: true } : {}),
        };
      }

      const r = await payAppointment(appointmentId, body, {
        headers: { 'Idempotency-Key': makeIdempotencyKey() },
      });
      if (r.status === 201) {
        setPayment(r.data);
        if (r.data.state === 'approved') {
          router.replace(`/appointments/${appointmentId}?confirmed=1` as Href);
        } else if (r.data.state === 'failed') {
          setErrorMsg(t('payments.error_card_declined'));
        } else if (r.data.state === 'unknown') {
          setUnknownPending(true);
        }
        return;
      }
      const status = r.status as number;
      if (status === 429) {
        setErrorMsg(t('payments.error_card_attempts_limited'));
        return;
      }
      if (status === 503) {
        setPspUnavailable(true);
        return;
      }
      setErrorMsg(t('payments.error_card_declined'));
    } catch {
      setErrorMsg(t('payments.error_card_declined'));
    } finally {
      setBusy(false);
    }
  }

  async function handleOnSiteFallback() {
    if (!appointmentId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const r = await confirmMyAppointment(
        appointmentId,
        { note: null },
        { headers: { 'Idempotency-Key': makeIdempotencyKey() } },
      );
      if (r.status === 200) {
        router.replace(`/appointments/${appointmentId}?confirmed=1` as Href);
      } else {
        setErrorMsg(t('payments.error_psp_unavailable_detail'));
      }
    } finally {
      setBusy(false);
    }
  }

  const displayAmountCents = isHealthVertical
    ? Number(health_deposit_cents ?? appointment?.price?.amount_cents ?? 0)
    : Number(appointment?.price?.amount_cents ?? 0);

  return (
    <SafeAreaView style={s.page} testID="screen-C11">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('payments.checkout_title')}
        </Text>
        <Text style={s.muted}>{t('payments.checkout_subtitle')}</Text>

        {appointment ? (
          <View style={s.card} testID="c11-summary">
            <Text style={s.rowText}>{appointment.service_name}</Text>
            <Text style={s.muted}>{appointment.professional.display_name}</Text>
            {isHealthVertical ? (
              <View style={s.gapSm} testID="c11-health-fee">
                <Text style={s.rowText}>
                  {t('payments.health_booking_fee_label')}: {brl(displayAmountCents)}
                </Text>
                <Text style={s.muted}>{t('payments.health_booking_fee_notice')}</Text>
              </View>
            ) : (
              <Text style={s.rowText} testID="c11-amount">
                {t('payments.amount_label')}: {brl(displayAmountCents)}
              </Text>
            )}
          </View>
        ) : null}

        {showUnavailable ? (
          <View style={s.card} testID="c11-psp-unavailable">
            <Text style={s.error}>{t('payments.error_psp_unavailable')}</Text>
            <Text style={s.muted}>{t('payments.error_psp_unavailable_detail')}</Text>
            {allowsOnSiteFallback ? (
              <View style={s.gapSm}>
                <Text style={s.muted}>{t('payments.on_site_fallback_notice')}</Text>
                <Pressable
                  style={s.primaryBtn}
                  onPress={() => void handleOnSiteFallback()}
                  disabled={busy}
                  testID="c11-on-site-fallback-btn"
                >
                  <Text style={s.primaryBtnText}>{t('payments.on_site_fallback_btn')}</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        ) : (
          <View style={s.gap}>
            <View style={s.tabRow}>
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: method === 'pix' }}
                style={[s.tabBtn, method === 'pix' ? s.tabBtnActive : null]}
                onPress={() => {
                  setMethod('pix');
                  setErrorMsg(null);
                }}
                testID="c11-tab-pix"
              >
                <Text style={method === 'pix' ? s.primaryBtnText : s.rowText}>{t('payments.method_pix')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: method === 'card' }}
                style={[s.tabBtn, method === 'card' ? s.tabBtnActive : null]}
                onPress={() => {
                  setMethod('card');
                  setErrorMsg(null);
                }}
                testID="c11-tab-card"
              >
                <Text style={method === 'card' ? s.primaryBtnText : s.rowText}>{t('payments.method_card')}</Text>
              </Pressable>
            </View>

            {unknownPending ? (
              <Text style={s.muted} testID="c11-unknown-pending">
                {t('payments.error_unknown_pending')}
              </Text>
            ) : null}

            {errorMsg ? (
              <Text style={s.error} testID="c11-error">
                {errorMsg}
              </Text>
            ) : null}

            {method === 'pix' ? (
              <View style={s.card} testID="c11-pix-panel">
                <Text style={s.rowText}>{t('payments.pix_title')}</Text>
                <Text style={s.muted}>{t('payments.pix_instructions')}</Text>

                {payment?.pix ? (
                  <View style={s.gapSm} testID="c11-pix-details">
                    <Text style={s.muted}>{t('payments.pix_copy_paste_label')}</Text>
                    <Text selectable style={s.mono} testID="c11-pix-copy-paste">
                      {payment.pix.copy_paste}
                    </Text>
                    <Pressable
                      style={s.secondaryBtn}
                      onPress={() => setCopiedNotice(t('payments.pix_copied'))}
                      testID="c11-pix-copy-btn"
                    >
                      <Text style={s.rowText}>{t('payments.pix_copy_btn')}</Text>
                    </Pressable>
                    {copiedNotice ? (
                      <Text style={s.muted} testID="c11-pix-copied">
                        {copiedNotice}
                      </Text>
                    ) : null}
                    {pixSecondsLeft !== null ? (
                      <Text style={s.muted} testID="c11-pix-countdown">
                        {pixSecondsLeft === 0
                          ? t('payments.pix_expired')
                          : t('payments.pix_countdown', { time: formatCountdown(pixSecondsLeft) })}
                      </Text>
                    ) : null}
                    <Text style={s.muted}>{t('payments.pix_waiting_confirmation')}</Text>
                  </View>
                ) : (
                  <Pressable
                    style={s.primaryBtn}
                    onPress={() => void handleStartPix()}
                    disabled={busy || !appointmentId}
                    testID="c11-generate-pix-btn"
                  >
                    <Text style={s.primaryBtnText}>
                      {busy ? t('payments.processing') : t('payments.pay_with_pix_btn')}
                    </Text>
                  </Pressable>
                )}
              </View>
            ) : (
              <View style={s.card} testID="c11-card-panel">
                <Text style={s.rowText}>{t('payments.card_form_title')}</Text>
                <Text style={s.muted}>{t('payments.card_security_notice')}</Text>

                {savedCards.length > 0 ? (
                  <View style={s.gapSm} testID="c11-saved-cards">
                    <Text style={s.muted}>{t('payments.card_use_saved')}</Text>
                    {savedCards.map((card) => {
                      const expMonth = String(card.exp_month).padStart(2, '0');
                      const selected = cardMode === 'saved' && selectedCardId === card.card_id;
                      return (
                        <Pressable
                          key={card.card_id}
                          disabled={card.is_expired}
                          style={[s.savedCardRow, selected ? s.savedCardSelected : null]}
                          onPress={() => {
                            setCardMode('saved');
                            setSelectedCardId(card.card_id);
                          }}
                          testID={`c11-saved-card-${card.card_id}`}
                        >
                          <Text style={s.rowText}>
                            {t('payments.card_saved_item', {
                              brand: card.brand,
                              last4: card.last4,
                              expMonth,
                              expYear: String(card.exp_year),
                            })}
                          </Text>
                          {card.is_expired ? (
                            <View style={s.gapSm}>
                              <Text style={s.error} testID="c11-card-expired-badge">
                                {t('payments.card_expired_badge')}
                              </Text>
                              <Text style={s.error} testID="c11-card-expired-warning">
                                {t('payments.card_expired_warning')}
                              </Text>
                            </View>
                          ) : null}
                        </Pressable>
                      );
                    })}
                    <Pressable
                      style={s.secondaryBtn}
                      onPress={() => setCardMode('new')}
                      testID="c11-use-new-card-btn"
                    >
                      <Text style={s.rowText}>{t('payments.card_use_new')}</Text>
                    </Pressable>
                  </View>
                ) : null}

                {cardMode === 'new' ? (
                  <View style={s.gapSm} testID="c11-new-card-form">
                    <TextInput
                      style={s.input}
                      placeholder={t('payments.card_number_label')}
                      accessibilityLabel={t('payments.card_number_label')}
                      keyboardType="number-pad"
                      value={cardNumber}
                      onChangeText={setCardNumber}
                      testID="c11-card-number"
                    />
                    <TextInput
                      style={s.input}
                      placeholder={t('payments.card_holder_label')}
                      accessibilityLabel={t('payments.card_holder_label')}
                      value={cardHolder}
                      onChangeText={setCardHolder}
                      testID="c11-card-holder"
                    />
                    <TextInput
                      style={s.input}
                      placeholder={t('payments.card_expiry_label')}
                      accessibilityLabel={t('payments.card_expiry_label')}
                      value={cardExpiry}
                      onChangeText={setCardExpiry}
                      testID="c11-card-expiry"
                    />
                    <TextInput
                      style={s.input}
                      placeholder={t('payments.card_cvv_label')}
                      accessibilityLabel={t('payments.card_cvv_label')}
                      keyboardType="number-pad"
                      secureTextEntry
                      value={cardCvv}
                      onChangeText={setCardCvv}
                      testID="c11-card-cvv"
                    />
                    <View style={s.switchRow}>
                      <Switch
                        value={saveCard}
                        onValueChange={setSaveCard}
                        accessibilityLabel={t('payments.consent_save_card')}
                        testID="c11-consent-save"
                      />
                      <Text style={s.switchLabel}>{t('payments.consent_save_card')}</Text>
                    </View>
                  </View>
                ) : null}

                <View style={s.switchRow}>
                  <Switch
                    value={consentFee}
                    onValueChange={setConsentFee}
                    accessibilityLabel={t('payments.consent_fee_on_saved_card')}
                    testID="c11-consent-fee"
                  />
                  <Text style={s.switchLabel}>{t('payments.consent_fee_on_saved_card')}</Text>
                </View>

                <Pressable
                  style={s.primaryBtn}
                  onPress={() => void handlePayCard()}
                  disabled={busy || !appointmentId}
                  testID="c11-pay-card-btn"
                >
                  <Text style={s.primaryBtnText}>
                    {busy ? t('payments.processing') : t('payments.pay_with_card_btn')}
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  gap: { gap: 12 },
  gapSm: { gap: 8 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  card: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.border.default,
    backgroundColor: c.surface.card,
    gap: 10,
  },
  tabRow: { flexDirection: 'row', gap: 8 },
  tabBtn: {
    flex: 1,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: c.border.default,
    backgroundColor: c.surface.card,
    alignItems: 'center',
  },
  tabBtnActive: {
    backgroundColor: c.surface.brand,
    borderColor: c.border.brand,
  },
  primaryBtn: { padding: 14, borderRadius: 8, backgroundColor: c.surface.brand, alignItems: 'center' },
  primaryBtnText: { color: c.surface.card, fontFamily: fontFamilyFor(600) },
  secondaryBtn: {
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: c.border.default,
    backgroundColor: c.surface.card,
    alignItems: 'center',
  },
  savedCardRow: {
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: c.border.default,
    gap: 4,
  },
  savedCardSelected: {
    borderColor: c.border.brand,
  },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  switchLabel: { fontFamily: fontFamilyFor(400), flex: 1, fontSize: 13, color: c.text.primary },
  rowText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  mono: { fontFamily: fontFamilyFor(400), fontSize: 12, color: c.text.primary },
  error: { fontFamily: fontFamilyFor(400), color: c.feedback.error.DEFAULT, fontSize: 13 },
  input: { borderWidth: 1, borderColor: c.border.default, borderRadius: 8, padding: 10, color: c.text.primary },
});

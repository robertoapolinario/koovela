import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import {
  getPaymentRequest,
  listSavedCards,
  payPaymentRequest,
  type PaymentRequest,
  type PaymentRequestPayment,
  type SavedCard,
} from '@koovela/sdk/payments';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { randomTokenSuffix } from '../../../src/payments/token-suffix';

const c = tokens.color;
const MAX_PIX_SECONDS = 30 * 60;
const POLL_INTERVAL_MS = 1500;

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number(cents ?? 0) / 100,
  );

const formatCountdown = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

const makeIdempotencyKey = () => `mob-prq-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

function detectBrand(digits: string): string {
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(digits)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'Amex';
  return 'Elo';
}

function parseExpiry(raw: string): { month: number; year: number } | null {
  const match = /^(\d{2})\/(\d{2}|\d{4})$/.exec(raw.trim());
  if (!match) return null;
  const month = Number(match[1]);
  const rawYear = Number(match[2]);
  const year = rawYear < 100 ? 2000 + rawYear : rawYear;
  if (month < 1 || month > 12 || year < 2020) return null;
  return { month, year };
}

/**
 * Tokenizador sandbox client-side do PSP (REQ-PAG-003).
 * Nunca envia PAN ou CVV para os servidores da Koovela — retorna apenas `card_token`.
 */
async function tokenizeCardInPsp(input: {
  number: string;
  holderName: string;
  expiry: string;
  cvv: string;
}): Promise<{ card_token: string; brand: string; last4: string; exp_month: number; exp_year: number }> {
  const digits = input.number.replace(/\D+/g, '');
  const cvvDigits = input.cvv.replace(/\D+/g, '');
  const exp = parseExpiry(input.expiry);
  if (digits.length < 13 || digits.length > 19 || input.holderName.trim().length < 2 || cvvDigits.length < 3 || !exp) {
    throw new Error('payments.invalid_card');
  }
  const brand = detectBrand(digits);
  const last4 = digits.slice(-4);
  const cardToken =
    last4 === '0002'
      ? 'tok_refuse'
      : `tok_fake_${brand.toLowerCase()}_${last4}_${randomTokenSuffix()}`;
  return { card_token: cardToken, brand, last4, exp_month: exp.month, exp_year: exp.year };
}

interface ProblemLike {
  readonly code?: string;
  readonly detail?: string;
}

/**
 * Pagamento de pedido do restante ou diferença do "a partir de" no app (Spec 012 US4 T082; REQ-PAG-026).
 * Tela nova sem quadro próprio no Figma — registrada em `docs/design/telas-sem-prototipo-012.md`.
 */
export default function ConsumerPaymentRequestMobile() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const requestId = String(id ?? '');

  const [request, setRequest] = useState<PaymentRequest | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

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

  const [payment, setPayment] = useState<PaymentRequestPayment | null>(null);
  const [pixSecondsLeft, setPixSecondsLeft] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const pixKeyRef = useRef<{ requestId: string; key: string }>({
    requestId,
    key: makeIdempotencyKey(),
  });

  const getPixIdempotencyKey = () => {
    if (pixKeyRef.current.requestId !== requestId) {
      pixKeyRef.current = { requestId, key: makeIdempotencyKey() };
    }
    return pixKeyRef.current.key;
  };

  useEffect(() => {
    pixKeyRef.current = { requestId, key: makeIdempotencyKey() };
    setRequest(null);
    setPayment(null);
    setPixSecondsLeft(null);
    setErrorMsg(null);
    setNotFound(false);
  }, [requestId]);

  const loadRequest = useCallback(async () => {
    if (!requestId) {
      setNotFound(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    setNotFound(false);
    setErrorMsg(null);
    try {
      const res = await getPaymentRequest(requestId);
      if (res.status === 200) {
        setRequest(res.data);
      } else if (res.status === 404) {
        setNotFound(true);
      } else {
        setErrorMsg(t('payments.payment_request.error_load'));
      }
    } catch {
      setErrorMsg(t('payments.payment_request.error_load'));
    } finally {
      setLoading(false);
    }
  }, [requestId]);

  useEffect(() => {
    void loadRequest();
  }, [loadRequest]);

  useEffect(() => {
    let active = true;
    void listSavedCards()
      .then((res) => {
        if (!active) return;
        if (res.status === 200 && Array.isArray(res.data?.cards)) {
          setSavedCards(res.data.cards);
          const firstValid = res.data.cards.find((card) => !card.is_expired);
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

  const isPaid = request?.state === 'paid' || payment?.state === 'approved';
  const isCancelled = request?.state === 'cancelled';

  useEffect(() => {
    const expiresAt = payment?.pix?.expires_at;
    if (!expiresAt || isPaid) {
      setPixSecondsLeft(null);
      return;
    }
    const tick = () => {
      const rem = Math.max(
        0,
        Math.min(MAX_PIX_SECONDS, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000)),
      );
      setPixSecondsLeft(rem);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [payment?.pix?.expires_at, isPaid]);

  useEffect(() => {
    const shouldPoll =
      Boolean(requestId) &&
      !isPaid &&
      (payment?.state === 'pending' || payment?.state === 'unknown');
    if (!shouldPoll) return;
    let active = true;
    const timer = setInterval(() => {
      void getPaymentRequest(requestId)
        .then((res) => {
          if (active && res.status === 200) {
            setRequest(res.data);
          }
        })
        .catch(() => {});
    }, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [requestId, isPaid, payment?.state]);

  function handlePayError(status: number, data: unknown) {
    const problem = data as ProblemLike | undefined;
    if (status === 429 || problem?.code === 'payments.card_attempts_limited') {
      setErrorMsg(t('payments.error_card_attempts_limited'));
      return;
    }
    if (status === 503 || problem?.code === 'payments.psp_unavailable') {
      setErrorMsg(t('payments.error_psp_unavailable'));
      return;
    }
    if (status === 409) {
      setErrorMsg(problem?.detail ?? t('payments.payment_request.error_conflict'));
      return;
    }
    setErrorMsg(problem?.detail ?? t('payments.payment_request.error_pay'));
  }

  async function handlePayPix() {
    if (!requestId || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await payPaymentRequest(
        requestId,
        { method: 'pix' },
        { headers: { 'Idempotency-Key': getPixIdempotencyKey() } },
      );
      if (res.status === 201) {
        setPayment(res.data);
        if (res.data.state === 'approved') {
          setRequest((prev) => (prev ? { ...prev, state: 'paid' } : prev));
        }
        return;
      }
      handlePayError(res.status, res.data);
    } catch {
      setErrorMsg(t('payments.payment_request.error_pay'));
    } finally {
      setBusy(false);
    }
  }

  async function handlePayCard() {
    if (!requestId || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      let body: Parameters<typeof payPaymentRequest>[1];
      if (cardMode === 'saved' && selectedCardId) {
        body = { method: 'card', saved_card_id: selectedCardId };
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
          save_card: saveCard,
          consent_fee_on_saved_card: saveCard ? consentFee : false,
          card_metadata: {
            brand: tokenized.brand,
            last4: tokenized.last4,
            exp_month: tokenized.exp_month,
            exp_year: tokenized.exp_year,
          },
        };
      }
      const res = await payPaymentRequest(requestId, body, {
        headers: { 'Idempotency-Key': makeIdempotencyKey() },
      });
      if (res.status === 201) {
        setPayment(res.data);
        if (res.data.state === 'approved') {
          setRequest((prev) => (prev ? { ...prev, state: 'paid' } : prev));
        } else if (res.data.state === 'failed' || res.data.state === 'refused') {
          setErrorMsg(t('payments.error_card_declined'));
        }
        return;
      }
      handlePayError(res.status, res.data);
    } catch {
      setErrorMsg(t('payments.payment_request.error_pay'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={s.page} testID="screen-payment-request-mobile">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('payments.payment_request.title')}
        </Text>
        <Text style={s.subtitle}>{t('payments.payment_request.subtitle')}</Text>

        {loading ? (
          <Text style={s.subtitle}>{t('payments.payment_request.loading')}</Text>
        ) : notFound ? (
          <Text style={s.error} testID="prq-mob-not-found">
            {t('payments.payment_request.not_found')}
          </Text>
        ) : request ? (
          <View style={s.card}>
            <Text style={s.label}>{t('payments.amount_label')}</Text>
            <Text style={s.amount} testID="prq-mob-amount">
              {brl(request.amount.amount_cents)}
            </Text>
            <Text style={s.subtitle}>
              {request.kind === 'difference'
                ? t('payments.payment_request.kind_difference')
                : t('payments.payment_request.kind_remainder')}
            </Text>

            {isPaid ? (
              <Text style={s.success} testID="prq-mob-paid">
                {t('payments.payment_request.confirmed_detail')}
              </Text>
            ) : isCancelled ? (
              <Text style={s.subtitle} testID="prq-mob-cancelled">
                {t('payments.payment_request.cancelled_detail')}
              </Text>
            ) : (
              <>
                {errorMsg ? (
                  <Text style={s.error} accessibilityRole="alert" testID="prq-mob-error">
                    {errorMsg}
                  </Text>
                ) : null}

                <View style={s.tabs}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: method === 'pix' }}
                    onPress={() => setMethod('pix')}
                    style={[s.chip, method === 'pix' && s.chipActive]}
                    testID="prq-mob-tab-pix"
                  >
                    <Text style={method === 'pix' ? s.chipTextActive : s.chipText}>
                      {t('payments.method_pix')}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: method === 'card' }}
                    onPress={() => setMethod('card')}
                    style={[s.chip, method === 'card' && s.chipActive]}
                    testID="prq-mob-tab-card"
                  >
                    <Text style={method === 'card' ? s.chipTextActive : s.chipText}>
                      {t('payments.method_card')}
                    </Text>
                  </Pressable>
                </View>

                {method === 'pix' ? (
                  <View style={s.section}>
                    {!payment?.pix ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => void handlePayPix()}
                        style={s.btn}
                        testID="prq-mob-generate-pix-btn"
                      >
                        <Text style={s.btnText}>
                          {busy ? t('payments.processing') : t('payments.payment_request.pay_pix_btn')}
                        </Text>
                      </Pressable>
                    ) : (
                      <>
                        <Text style={s.label}>{t('payments.pix_copy_paste_label')}</Text>
                        <Text style={s.code} testID="prq-mob-pix-copy-paste">
                          {payment.pix.copy_paste}
                        </Text>
                        {pixSecondsLeft !== null ? (
                          <Text style={s.subtitle} testID="prq-mob-pix-countdown">
                            {pixSecondsLeft > 0
                              ? t('payments.pix_countdown', {
                                  time: formatCountdown(pixSecondsLeft),
                                })
                              : t('payments.pix_expired')}
                          </Text>
                        ) : null}
                        <Text style={s.subtitle}>
                          {t('payments.payment_request.waiting_confirmation')}
                        </Text>
                      </>
                    )}
                  </View>
                ) : (
                  <View style={s.section}>
                    <Text style={s.subtitle}>{t('payments.card_security_notice')}</Text>
                    {savedCards.length > 0 && cardMode === 'saved' ? (
                      <View style={s.section}>
                        {savedCards.map((card) => (
                          <Pressable
                            key={card.card_id}
                            accessibilityRole="button"
                            disabled={card.is_expired}
                            onPress={() => setSelectedCardId(card.card_id)}
                            style={[s.chip, selectedCardId === card.card_id && s.chipActive]}
                          >
                            <Text style={selectedCardId === card.card_id ? s.chipTextActive : s.chipText}>
                              {t('payments.card_saved_item', {
                                brand: card.brand,
                                last4: card.last4,
                                expMonth: String(card.exp_month).padStart(2, '0'),
                                expYear: String(card.exp_year),
                              })}
                            </Text>
                          </Pressable>
                        ))}
                        <Pressable accessibilityRole="button" onPress={() => setCardMode('new')}>
                          <Text style={s.link}>{t('payments.card_use_new')}</Text>
                        </Pressable>
                      </View>
                    ) : (
                      <View style={s.section}>
                        <TextInput
                          accessibilityLabel={t('payments.card_number_label')}
                          placeholder={t('payments.card_number_label')}
                          value={cardNumber}
                          onChangeText={setCardNumber}
                          keyboardType="number-pad"
                          style={s.input}
                          testID="prq-mob-card-number"
                        />
                        <TextInput
                          accessibilityLabel={t('payments.card_holder_label')}
                          placeholder={t('payments.card_holder_label')}
                          value={cardHolder}
                          onChangeText={setCardHolder}
                          style={s.input}
                          testID="prq-mob-card-holder"
                        />
                        <TextInput
                          accessibilityLabel={t('payments.card_expiry_label')}
                          placeholder={t('payments.card_expiry_label')}
                          value={cardExpiry}
                          onChangeText={setCardExpiry}
                          style={s.input}
                          testID="prq-mob-card-expiry"
                        />
                        <TextInput
                          accessibilityLabel={t('payments.card_cvv_label')}
                          placeholder={t('payments.card_cvv_label')}
                          value={cardCvv}
                          onChangeText={setCardCvv}
                          keyboardType="number-pad"
                          secureTextEntry
                          style={s.input}
                          testID="prq-mob-card-cvv"
                        />
                        <View style={s.switchRow}>
                          <Switch value={saveCard} onValueChange={setSaveCard} />
                          <Text style={s.switchLabel}>{t('payments.consent_save_card')}</Text>
                        </View>
                        {saveCard ? (
                          <View style={s.switchRow}>
                            <Switch value={consentFee} onValueChange={setConsentFee} />
                            <Text style={s.switchLabel}>{t('payments.consent_fee_on_saved_card')}</Text>
                          </View>
                        ) : null}
                      </View>
                    )}

                    <Pressable
                      accessibilityRole="button"
                      disabled={busy}
                      onPress={() => void handlePayCard()}
                      style={s.btn}
                      testID="prq-mob-pay-card-btn"
                    >
                      <Text style={s.btnText}>
                        {busy ? t('payments.processing') : t('payments.payment_request.pay_card_btn')}
                      </Text>
                    </Pressable>
                  </View>
                )}
              </>
            )}
          </View>
        ) : errorMsg ? (
          <Text style={s.error} testID="prq-mob-error">
            {errorMsg}
          </Text>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 14 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  subtitle: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  card: {
    backgroundColor: c.surface.card,
    borderWidth: 1,
    borderColor: c.border.default,
    borderRadius: 16,
    padding: 16,
    gap: 12,
  },
  label: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text.primary },
  amount: { fontFamily: fontFamilyFor(700), fontSize: 26, color: c.text.primary },
  tabs: { flexDirection: 'row', gap: 8 },
  chip: {
    minHeight: 44,
    paddingHorizontal: 14,
    justifyContent: 'center',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: c.border.default,
  },
  chipActive: { backgroundColor: c.surface.brand, borderColor: c.border.brand },
  chipText: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary },
  chipTextActive: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text['on-brand'] },
  section: { gap: 10 },
  input: {
    fontFamily: fontFamilyFor(400),
    minHeight: 44,
    borderWidth: 1,
    borderColor: c.border.default,
    borderRadius: 10,
    paddingHorizontal: 12,
    color: c.text.primary,
  },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  switchLabel: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary, flex: 1 },
  code: { fontFamily: fontFamilyFor(500), fontSize: 13, color: c.text.primary },
  link: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text.brand },
  btn: {
    minHeight: 48,
    backgroundColor: c.surface.brand,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  btnText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text['on-brand'] },
  success: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.feedback.success.DEFAULT },
  error: { fontFamily: fontFamilyFor(500), fontSize: 14, color: c.feedback.error.DEFAULT },
});

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, data, useLoaderData, useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import {
  confirmMyAppointment,
  getMyAppointment,
  type Appointment,
} from '@koovela/sdk/appointments';
import { evaluateFlagsForClient } from '@koovela/sdk/backoffice';
import {
  listSavedCards,
  payAppointment,
  type Payment,
  type SavedCard,
} from '@koovela/sdk/payments';
import { ApiStatus, Button } from '@koovela/ui-web';
import { appOriginFromLocation, isAppHost } from '../host.ts';
import { OfferOptinQuestion } from '../offer-optin.tsx';
import { isCheckoutAvailable, tokenizeCardInPsp } from '../payments/psp-tokenize.ts';
import { loadPublicPage } from '../public-api.ts';
import { normalizeSlug } from '../slug.ts';
import type { Route } from './+types/book-payment';

const MAX_PIX_SECONDS = 30 * 60;
const POLL_INTERVAL_MS = 1500;

const FLAG_DEFAULTS = {
  'payments.enabled': false,
  'payments.checkout_kill': true,
} as const;

type PaymentFlagKey = keyof typeof FLAG_DEFAULTS;

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

const formatCountdown = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

const safeUuid = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

function usePaymentFlags(slug: string) {
  const [values, setValues] = useState<Record<string, boolean>>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    void evaluateFlagsForClient({ slug })
      .then((r) => {
        if (!active) return;
        if (r.status === 200 && r.data?.flags) {
          setValues(r.data.flags);
        }
      })
      .catch(() => {
        // Mantém valores seguros em caso de falha de rede.
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [slug]);

  const useFlag = useCallback(
    (key: PaymentFlagKey): boolean => (key in values ? Boolean(values[key]) : FLAG_DEFAULTS[key]),
    [values],
  );

  return { useFlag, loaded };
}

/**
 * W13 · Checkout online do agendamento (Spec 012, REQ-PAG-020/021/022/024/025/046, T032/T066):
 * página única reunindo escolha de forma de pagamento (Pix ou cartão de crédito à vista),
 * QR Code + copia-e-cola com contagem regressiva e confirmação automática sem recarregar.
 */
export async function loader({ params, request }: Route.LoaderArgs) {
  if (isAppHost(request)) throw data(null, { status: 404 });
  const slug = normalizeSlug(params.slug ?? '');
  const page = await loadPublicPage(request, slug);
  if (page.kind !== 'page') throw data(null, { status: 404 });
  return { slug, business: page.body };
}

export function meta({ data: d }: Route.MetaArgs) {
  const title = d?.business
    ? `${t('payments.checkout_title')} · ${d.business.name} · Koovela`
    : `${t('payments.checkout_title')} · Koovela`;
  return [{ title }];
}

export default function BookPayment() {
  const { slug, business } = useLoaderData<typeof loader>();
  const [search] = useSearchParams();
  const appointmentId = search.get('appointment_id') ?? '';

  const { useFlag, loaded: flagsLoaded } = usePaymentFlags(slug);
  const paymentsEnabled = useFlag('payments.enabled');
  const checkoutKill = useFlag('payments.checkout_kill');

  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [savedCards, setSavedCards] = useState<SavedCard[]>([]);
  const [method, setMethod] = useState<'pix' | 'card'>('pix');
  const [cardMode, setCardMode] = useState<'saved' | 'new'>('new');
  const [selectedCardId, setSelectedCardId] = useState<string>('');

  // Formulário de novo cartão (dados permanecem apenas em memória local e são tokenizados no adaptador PSP).
  const [cardNumber, setCardNumber] = useState('');
  const [cardHolder, setCardHolder] = useState('');
  const [cardExpiry, setCardExpiry] = useState('');
  const [cardCvv, setCardCvv] = useState('');
  const [saveCard, setSaveCard] = useState(false);
  const [consentFee, setConsentFee] = useState(false);

  const [payment, setPayment] = useState<Payment | null>(null);
  const [pixSecondsLeft, setPixSecondsLeft] = useState<number | null>(null);
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [pspUnavailable, setPspUnavailable] = useState(false);
  const [unknownPending, setUnknownPending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pixIdempotencyKeyRef = useRef<string>(safeUuid());

  const isHealthVertical = business.price_display === 'never';
  const allowsOnSiteFallback = business.payment_mode === 'online_and_on_site' || business.payment_mode === 'on_site_only';
  const checkoutAllowed = !flagsLoaded || isCheckoutAvailable({ paymentsEnabled, checkoutKill });
  const showUnavailable = pspUnavailable || !checkoutAllowed;

  useEffect(() => {
    if (!appointmentId) return;
    let active = true;
    void getMyAppointment(appointmentId)
      .then((r) => {
        if (!active) return;
        if (r.status === 200) {
          setAppointment(r.data);
          if (r.data.state === 'CONFIRMADO') setConfirmed(true);
        }
      })
      .catch(() => {
        // Ignora erro inicial; o usuário pode tentar novamente.
      });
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
          const firstValid = r.data.cards.find((c) => !c.is_expired);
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

  // Contagem regressiva do Pix (limitada a 30 min conforme REQ-PAG-021).
  useEffect(() => {
    const expiresAt = payment?.pix?.expires_at;
    if (!expiresAt || confirmed) {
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
  }, [payment?.pix?.expires_at, confirmed]);

  // Polling de status do agendamento para confirmar automaticamente sem recarregar (REQ-PAG-022).
  useEffect(() => {
    const shouldPoll =
      Boolean(appointmentId) &&
      !confirmed &&
      (payment?.state === 'pending' || payment?.state === 'unknown' || unknownPending);
    if (!shouldPoll) return;

    let active = true;
    const poll = () => {
      void getMyAppointment(appointmentId)
        .then((r) => {
          if (!active) return;
          if (r.status === 200) {
            setAppointment(r.data);
            if (r.data.state === 'CONFIRMADO') {
              setConfirmed(true);
            }
          }
        })
        .catch(() => {
          // Próxima tentativa no intervalo seguinte.
        });
    };

    const id = setInterval(poll, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [appointmentId, confirmed, payment?.state, unknownPending]);

  const pixQrDataUri = useMemo(() => {
    const svg = payment?.pix?.qr_code_svg;
    if (!svg) return null;
    if (svg.startsWith('data:image/')) return svg;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }, [payment?.pix?.qr_code_svg]);

  const depositDueRaw =
    appointment?.frozen && 'deposit_due_cents' in appointment.frozen
      ? appointment.frozen.deposit_due_cents
      : null;
  const depositDueCents = depositDueRaw ? Number(depositDueRaw) : null;
  const hasDeposit = depositDueCents !== null && Number.isFinite(depositDueCents) && depositDueCents > 0;
  const fullPriceCents = Number(appointment?.price?.amount_cents ?? 0);
  const displayAmountCents = isHealthVertical
    ? Number(business.health_deposit?.amount_cents ?? (hasDeposit ? depositDueCents : fullPriceCents))
    : hasDeposit
      ? depositDueCents
      : fullPriceCents;

  async function handleStartPix() {
    if (!appointmentId) return;
    setBusy(true);
    setErrorMsg(null);
    setErrorCode(null);
    try {
      const r = await payAppointment(
        appointmentId,
        { method: 'pix' },
        { headers: { 'Idempotency-Key': pixIdempotencyKeyRef.current } },
      );
      if (r.status === 201) {
        setPayment(r.data);
        if (r.data.state === 'approved') {
          setConfirmed(true);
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
        setErrorCode('payments.card_attempts_limited');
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

  async function handleCopyPix() {
    const code = payment?.pix?.copy_paste;
    if (!code) return;
    try {
      await navigator.clipboard?.writeText(code);
    } catch {
      // Ambientes sem permissão de clipboard ainda exibem o campo selecionável.
    }
    setCopiedNotice(t('payments.pix_copied'));
  }

  async function handlePayWithCard(e: React.FormEvent) {
    e.preventDefault();
    if (!appointmentId) return;
    setBusy(true);
    setErrorMsg(null);
    setErrorCode(null);

    try {
      let body:
        | { method: 'card'; saved_card_id: string; consent_fee_on_saved_card?: boolean }
        | { method: 'card'; card_token: string; save_card?: boolean; consent_fee_on_saved_card?: boolean };

      if (cardMode === 'saved' && selectedCardId) {
        const chosen = savedCards.find((c) => c.card_id === selectedCardId);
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
        headers: { 'Idempotency-Key': safeUuid() },
      });

      if (r.status === 201) {
        setPayment(r.data);
        if (r.data.state === 'approved') {
          setConfirmed(true);
        } else if (r.data.state === 'failed') {
          setErrorCode('payments.card_declined');
          setErrorMsg(t('payments.error_card_declined'));
        } else if (r.data.state === 'unknown') {
          setUnknownPending(true);
        }
        return;
      }

      const status = r.status as number;
      if (status === 429) {
        setErrorCode('payments.card_attempts_limited');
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
        { headers: { 'Idempotency-Key': safeUuid() } },
      );
      if (r.status === 200) {
        setAppointment(r.data);
        setConfirmed(true);
        return;
      }
      setErrorMsg(t('payments.error_psp_unavailable_detail'));
    } catch {
      setErrorMsg(t('payments.error_psp_unavailable_detail'));
    } finally {
      setBusy(false);
    }
  }

  const appointmentDetailHref =
    typeof window !== 'undefined'
      ? `${appOriginFromLocation(window.location)}/appointments/${appointmentId}`
      : `/appointments/${appointmentId}`;

  return (
    <>
      <main id="conteudo" className="kv-main kv-stack" data-screen-code="W13">
        <p>
          <Link to={`/${slug}/agendar`} className="kv-auth-link">
            {t('payments.back_to_booking_btn')}
          </Link>
        </p>

        <div className="kv-panel kv-stack">
          <h1>{t('payments.checkout_title')}</h1>
          <p className="kv-muted">{t('payments.checkout_subtitle')}</p>

          {appointment ? (
            <section className="kv-stack" aria-label={t('payments.amount_label')} data-testid="checkout-summary">
              <p>
                {t('appointments.service_dot_pro', {
                  service: appointment.service_name,
                  professional: appointment.professional.display_name,
                })}
              </p>
              {isHealthVertical ? (
                <div className="kv-stack" data-testid="health-booking-fee">
                  <p>
                    <strong>{t('payments.health_booking_fee_label')}:</strong> {brl(displayAmountCents)}
                  </p>
                  <p className="kv-muted">{t('payments.health_booking_fee_notice')}</p>
                </div>
              ) : hasDeposit ? (
                <div className="kv-stack" data-testid="checkout-deposit">
                  <p data-testid="checkout-amount">
                    <strong>{t('payments.deposit_due_label')}:</strong> {brl(displayAmountCents)}
                  </p>
                  {fullPriceCents > displayAmountCents ? (
                    <p className="kv-muted" data-testid="checkout-remaining">
                      {t('payments.remaining_on_site', {
                        total: brl(fullPriceCents),
                        remaining: brl(fullPriceCents - displayAmountCents),
                      })}
                    </p>
                  ) : null}
                </div>
              ) : (
                <p data-testid="checkout-amount">
                  <strong>{t('payments.amount_label')}:</strong> {brl(displayAmountCents)}
                </p>
              )}
            </section>
          ) : isHealthVertical && business.health_deposit ? (
            <div className="kv-stack" data-testid="health-booking-fee">
              <p>
                <strong>{t('payments.health_booking_fee_label')}:</strong> {brl(business.health_deposit.amount_cents)}
              </p>
              <p className="kv-muted">{t('payments.health_booking_fee_notice')}</p>
            </div>
          ) : null}

          {confirmed ? (
            <>
              <section className="kv-stack" role="status" aria-live="polite" data-testid="payment-confirmed">
                <h2>{t('payments.confirmed_title')}</h2>
                <p>{t('payments.confirmed_detail')}</p>
                <div className="kv-row">
                  <Button asChild variant="secondary" data-testid="booking-repeat">
                    <a href={`${appointmentDetailHref}?repeat=1`}>{t('series.repeat_title')}</a>
                  </Button>
                  <a className="kv-auth-link" href={appointmentDetailHref} data-testid="view-appointment-link">
                    {t('payments.view_appointment_btn')}
                  </a>
                </div>
              </section>
              {appointment?.business_id ? <OfferOptinQuestion businessId={appointment.business_id} /> : null}
            </>
          ) : showUnavailable ? (
            <section className="kv-stack" role="alert" data-testid="psp-unavailable">
              <h2>{t('payments.error_psp_unavailable')}</h2>
              <p className="kv-muted">{t('payments.error_psp_unavailable_detail')}</p>
              {allowsOnSiteFallback ? (
                <div className="kv-stack">
                  <p>{t('payments.on_site_fallback_notice')}</p>
                  <div className="kv-row">
                    <Button
                      type="button"
                      variant="primary"
                      onClick={() => void handleOnSiteFallback()}
                      disabled={busy}
                      data-testid="on-site-fallback-btn"
                    >
                      {t('payments.on_site_fallback_btn')}
                    </Button>
                  </div>
                </div>
              ) : null}
            </section>
          ) : (
            <section className="kv-stack">
              <div className="kv-row" role="tablist" aria-label={t('payments.method_label')}>
                <Button
                  type="button"
                  role="tab"
                  aria-selected={method === 'pix'}
                  variant={method === 'pix' ? 'primary' : 'secondary'}
                  onClick={() => {
                    setMethod('pix');
                    setErrorMsg(null);
                  }}
                  data-testid="tab-pix"
                >
                  {t('payments.method_pix')}
                </Button>
                <Button
                  type="button"
                  role="tab"
                  aria-selected={method === 'card'}
                  variant={method === 'card' ? 'primary' : 'secondary'}
                  onClick={() => {
                    setMethod('card');
                    setErrorMsg(null);
                  }}
                  data-testid="tab-card"
                >
                  {t('payments.method_card')}
                </Button>
              </div>

              {unknownPending ? (
                <p role="status" aria-live="polite" data-testid="payment-unknown-pending">
                  {t('payments.error_unknown_pending')}
                </p>
              ) : null}

              {errorMsg ? (
                <p
                  role="alert"
                  className="kv-danger"
                  data-testid={errorCode === 'payments.card_attempts_limited' ? 'error-card-attempts-limited' : 'payment-error'}
                >
                  {errorMsg}
                </p>
              ) : null}

              {method === 'pix' ? (
                <div className="kv-stack" role="tabpanel" aria-label={t('payments.method_pix')} data-testid="pix-panel">
                  <h2>{t('payments.pix_title')}</h2>
                  <p className="kv-muted">{t('payments.pix_instructions')}</p>

                  {payment?.pix ? (
                    <div className="kv-stack" data-testid="pix-details">
                      {pixQrDataUri ? (
                        <img
                          src={pixQrDataUri}
                          alt={t('payments.pix_qr_alt')}
                          width={200}
                          height={200}
                          data-testid="pix-qr-image"
                        />
                      ) : null}

                      <label className="kv-field" htmlFor="pix-copy-paste">
                        <span>{t('payments.pix_copy_paste_label')}</span>
                        <input
                          id="pix-copy-paste"
                          type="text"
                          className="kv-input"
                          readOnly
                          value={payment.pix.copy_paste ?? ''}
                          data-testid="pix-copy-paste"
                        />
                      </label>

                      <div className="kv-row">
                        <Button type="button" variant="secondary" onClick={() => void handleCopyPix()} data-testid="pix-copy-btn">
                          {t('payments.pix_copy_btn')}
                        </Button>
                      </div>

                      {copiedNotice ? (
                        <p role="status" aria-live="polite" data-testid="pix-copied-notice">
                          {copiedNotice}
                        </p>
                      ) : null}

                      {pixSecondsLeft !== null ? (
                        <p className="kv-muted" aria-live="polite" data-testid="pix-countdown">
                          {pixSecondsLeft === 0
                            ? t('payments.pix_expired')
                            : t('payments.pix_countdown', { time: formatCountdown(pixSecondsLeft) })}
                        </p>
                      ) : null}

                      <p className="kv-muted" role="status" aria-live="polite">
                        {t('payments.pix_waiting_confirmation')}
                      </p>
                    </div>
                  ) : (
                    <div className="kv-row">
                      <Button
                        type="button"
                        variant="primary"
                        onClick={() => void handleStartPix()}
                        disabled={busy || !appointmentId}
                        data-testid="generate-pix-btn"
                      >
                        {busy ? t('payments.processing') : t('payments.pay_with_pix_btn')}
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <form
                  className="kv-stack"
                  role="tabpanel"
                  aria-label={t('payments.method_card')}
                  onSubmit={(e) => void handlePayWithCard(e)}
                  data-testid="card-panel"
                >
                  <h2>{t('payments.card_form_title')}</h2>
                  <p className="kv-muted">{t('payments.card_security_notice')}</p>

                  {savedCards.length > 0 ? (
                    <fieldset className="kv-stack" data-testid="saved-cards-fieldset">
                      <legend>{t('payments.card_use_saved')}</legend>
                      {savedCards.map((card) => {
                        const expMonth = String(card.exp_month).padStart(2, '0');
                        const label = t('payments.card_saved_item', {
                          brand: card.brand,
                          last4: card.last4,
                          expMonth,
                          expYear: String(card.exp_year),
                        });
                        return (
                          <div key={card.card_id} className="kv-stack" data-testid={`saved-card-${card.card_id}`}>
                            <label className="kv-row">
                              <input
                                type="radio"
                                name="saved_card_choice"
                                value={card.card_id}
                                checked={cardMode === 'saved' && selectedCardId === card.card_id}
                                disabled={card.is_expired}
                                onChange={() => {
                                  setCardMode('saved');
                                  setSelectedCardId(card.card_id);
                                }}
                              />
                              <span>{label}</span>
                              {card.is_expired ? (
                                <strong className="kv-danger" data-testid="card-expired-badge">
                                  {t('payments.card_expired_badge')}
                                </strong>
                              ) : null}
                            </label>
                            {card.is_expired ? (
                              <p className="kv-danger" data-testid="card-expired-warning">
                                {t('payments.card_expired_warning')}
                              </p>
                            ) : null}
                          </div>
                        );
                      })}
                      <label className="kv-row">
                        <input
                          type="radio"
                          name="saved_card_choice"
                          value="new"
                          checked={cardMode === 'new'}
                          onChange={() => setCardMode('new')}
                          data-testid="radio-new-card"
                        />
                        <span>{t('payments.card_use_new')}</span>
                      </label>
                    </fieldset>
                  ) : null}

                  {cardMode === 'new' ? (
                    <div className="kv-stack" data-testid="new-card-fields">
                      <label className="kv-field" htmlFor="card-number">
                        <span>{t('payments.card_number_label')}</span>
                        <input
                          id="card-number"
                          type="text"
                          inputMode="numeric"
                          autoComplete="cc-number"
                          className="kv-input"
                          value={cardNumber}
                          onChange={(e) => setCardNumber(e.target.value)}
                          required
                        />
                      </label>

                      <label className="kv-field" htmlFor="card-holder">
                        <span>{t('payments.card_holder_label')}</span>
                        <input
                          id="card-holder"
                          type="text"
                          autoComplete="cc-name"
                          className="kv-input"
                          value={cardHolder}
                          onChange={(e) => setCardHolder(e.target.value)}
                          required
                        />
                      </label>

                      <div className="kv-row">
                        <label className="kv-field" htmlFor="card-expiry">
                          <span>{t('payments.card_expiry_label')}</span>
                          <input
                            id="card-expiry"
                            type="text"
                            inputMode="numeric"
                            autoComplete="cc-exp"
                            className="kv-input"
                            value={cardExpiry}
                            onChange={(e) => setCardExpiry(e.target.value)}
                            required
                          />
                        </label>

                        <label className="kv-field" htmlFor="card-cvv">
                          <span>{t('payments.card_cvv_label')}</span>
                          <input
                            id="card-cvv"
                            type="password"
                            inputMode="numeric"
                            autoComplete="cc-csc"
                            className="kv-input"
                            value={cardCvv}
                            onChange={(e) => setCardCvv(e.target.value)}
                            required
                          />
                        </label>
                      </div>

                      <label className="kv-row">
                        <input
                          type="checkbox"
                          checked={saveCard}
                          onChange={(e) => setSaveCard(e.target.checked)}
                          data-testid="consent-save-card"
                        />
                        <span>{t('payments.consent_save_card')}</span>
                      </label>
                    </div>
                  ) : null}

                  <label className="kv-row">
                    <input
                      type="checkbox"
                      checked={consentFee}
                      onChange={(e) => setConsentFee(e.target.checked)}
                      data-testid="consent-fee-on-saved-card"
                    />
                    <span>{t('payments.consent_fee_on_saved_card')}</span>
                  </label>

                  <div className="kv-row">
                    <Button type="submit" variant="primary" disabled={busy || !appointmentId} data-testid="pay-card-btn">
                      {busy ? t('payments.processing') : t('payments.pay_with_card_btn')}
                    </Button>
                  </div>
                </form>
              )}
            </section>
          )}
        </div>
      </main>
      <footer className="kv-footer">
        <ApiStatus />
      </footer>
    </>
  );
}

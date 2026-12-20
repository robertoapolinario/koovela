import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { t } from '@koovela/i18n';
import {
  getPaymentRequest,
  listSavedCards,
  payPaymentRequest,
  type PaymentRequest,
  type PaymentRequestPayment,
  type ProblemResponse,
  type SavedCard,
} from '@koovela/sdk/payments';
import { Alert, Button, Field, Skeleton } from '@koovela/ui-web';
import { tokenizeCardInPsp } from '../payments/psp-tokenize.ts';

const MAX_PIX_SECONDS = 30 * 60;
const POLL_INTERVAL_MS = 1500;

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number(cents ?? 0) / 100,
  );

const formatCountdown = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

function nextIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `prq-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function meta() {
  return [{ title: `${t('payments.payment_request.title')} · Koovela` }];
}

/**
 * Pagamento de pedido do restante ou diferença do "a partir de" (Spec 012 US4 T082; REQ-PAG-026).
 * Tela nova sem quadro próprio no Figma — registrada em `docs/design/telas-sem-prototipo-012.md`.
 * Dados de cartão são tokenizados no adaptador PSP client-side (zero PAN/CVV enviado à Koovela).
 */
export default function PaymentRequestPage() {
  const { requestId = '' } = useParams<{ requestId: string }>();

  const [request, setRequest] = useState<PaymentRequest | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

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
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const pixIdemKeyRef = useRef<{ requestId: string; key: string }>({
    requestId,
    key: nextIdempotencyKey(),
  });

  const getPixIdempotencyKey = () => {
    if (pixIdemKeyRef.current.requestId !== requestId) {
      pixIdemKeyRef.current = { requestId, key: nextIdempotencyKey() };
    }
    return pixIdemKeyRef.current.key;
  };

  useEffect(() => {
    pixIdemKeyRef.current = { requestId, key: nextIdempotencyKey() };
    setRequest(null);
    setPayment(null);
    setPixSecondsLeft(null);
    setCopiedNotice(null);
    setErrorMessage(null);
    setErrorCode(null);
    setNotFound(false);
    setLoadError(null);
  }, [requestId]);

  const loadRequest = useCallback(async () => {
    if (!requestId) {
      setNotFound(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    setNotFound(false);
    setLoadError(null);
    try {
      const res = await getPaymentRequest(requestId);
      if (res.status === 200) {
        setRequest(res.data);
      } else if (res.status === 404) {
        setNotFound(true);
      } else {
        const problem = res.data as ProblemResponse | undefined;
        setLoadError(problem?.detail ?? t('payments.payment_request.error_load'));
      }
    } catch {
      setLoadError(t('payments.payment_request.error_load'));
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
          const firstValid = res.data.cards.find((c) => !c.is_expired);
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
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [payment?.pix?.expires_at, isPaid]);

  useEffect(() => {
    const shouldPoll =
      Boolean(requestId) &&
      !isPaid &&
      (payment?.state === 'pending' || payment?.state === 'unknown');
    if (!shouldPoll) return;
    let active = true;
    const id = setInterval(() => {
      void getPaymentRequest(requestId)
        .then((res) => {
          if (active && res.status === 200) {
            setRequest(res.data);
          }
        })
        .catch(() => {
          // Próxima tentativa no intervalo seguinte.
        });
    }, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [requestId, isPaid, payment?.state]);

  const pixQrDataUri = useMemo(() => {
    const svg = payment?.pix?.qr_code_svg;
    if (!svg) return null;
    if (svg.startsWith('data:image/')) return svg;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }, [payment?.pix?.qr_code_svg]);

  function handlePayError(status: number, data: unknown) {
    const problem = data as ProblemResponse | undefined;
    setErrorCode(problem?.code ?? null);
    if (status === 429 || problem?.code === 'payments.card_attempts_limited') {
      setErrorMessage(t('payments.error_card_attempts_limited'));
      return;
    }
    if (status === 503 || problem?.code === 'payments.psp_unavailable') {
      setErrorMessage(t('payments.error_psp_unavailable'));
      return;
    }
    if (status === 409) {
      setErrorMessage(problem?.detail ?? t('payments.payment_request.error_conflict'));
      return;
    }
    setErrorMessage(problem?.detail ?? t('payments.payment_request.error_pay'));
  }

  async function handlePayPix() {
    if (!requestId || busy) return;
    setBusy(true);
    setErrorMessage(null);
    setErrorCode(null);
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
      setErrorMessage(t('payments.payment_request.error_pay'));
    } finally {
      setBusy(false);
    }
  }

  async function handlePayCard(e: React.FormEvent) {
    e.preventDefault();
    if (!requestId || busy) return;
    setBusy(true);
    setErrorMessage(null);
    setErrorCode(null);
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
        headers: { 'Idempotency-Key': nextIdempotencyKey() },
      });
      if (res.status === 201) {
        setPayment(res.data);
        if (res.data.state === 'approved') {
          setRequest((prev) => (prev ? { ...prev, state: 'paid' } : prev));
        } else if (res.data.state === 'failed' || res.data.state === 'refused') {
          setErrorMessage(t('payments.error_card_declined'));
        }
        return;
      }
      handlePayError(res.status, res.data);
    } catch {
      setErrorMessage(t('payments.payment_request.error_pay'));
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyPix() {
    const code = payment?.pix?.copy_paste;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      // Ambientes sem clipboard mantêm o campo visível para cópia manual.
    }
    setCopiedNotice(t('payments.pix_copied'));
  }

  return (
    <section className="kv-stack" data-testid="screen-payment-request">
      <div className="kv-panel kv-stack">
        <h1>{t('payments.payment_request.title')}</h1>
        <p className="kv-muted">{t('payments.payment_request.subtitle')}</p>

        {loading ? (
          <Skeleton shape="card" />
        ) : notFound ? (
          <Alert tone="warning" title={t('payments.payment_request.not_found')} />
        ) : loadError ? (
          <Alert tone="error" title={loadError} />
        ) : request ? (
          <div className="kv-stack">
            <dl className="kv-stat-grid">
              <div className="kv-stat">
                <dt>{t('payments.amount_label')}</dt>
                <dd data-testid="payment-request-amount">{brl(request.amount.amount_cents)}</dd>
              </div>
              <div className="kv-stat">
                <dt>{t('payments.method_label')}</dt>
                <dd>
                  {request.kind === 'difference'
                    ? t('payments.payment_request.kind_difference')
                    : t('payments.payment_request.kind_remainder')}
                </dd>
              </div>
            </dl>

            {isPaid ? (
              <Alert tone="success" title={t('payments.payment_request.confirmed_title')}>
                <p data-testid="payment-request-paid">
                  {t('payments.payment_request.confirmed_detail')}
                </p>
              </Alert>
            ) : isCancelled ? (
              <Alert tone="info" title={t('payments.payment_request.cancelled_title')}>
                <p data-testid="payment-request-cancelled">
                  {t('payments.payment_request.cancelled_detail')}
                </p>
              </Alert>
            ) : (
              <div className="kv-stack">
                {errorMessage ? (
                  <div
                    data-testid={
                      errorCode === 'payments.card_attempts_limited'
                        ? 'error-card-attempts-limited'
                        : 'payment-request-error'
                    }
                  >
                    <Alert tone="error" title={errorMessage} />
                  </div>
                ) : null}

                {payment?.state === 'unknown' ? (
                  <Alert tone="info" title={t('payments.error_unknown_pending')} />
                ) : null}

                <div role="tablist" aria-label={t('payments.method_label')} className="kv-row">
                  <Button
                    type="button"
                    role="tab"
                    aria-selected={method === 'pix'}
                    variant={method === 'pix' ? 'primary' : 'secondary'}
                    onClick={() => setMethod('pix')}
                    data-testid="prq-tab-pix"
                  >
                    {t('payments.method_pix')}
                  </Button>
                  <Button
                    type="button"
                    role="tab"
                    aria-selected={method === 'card'}
                    variant={method === 'card' ? 'primary' : 'secondary'}
                    onClick={() => setMethod('card')}
                    data-testid="prq-tab-card"
                  >
                    {t('payments.method_card')}
                  </Button>
                </div>

                {method === 'pix' ? (
                  <div className="kv-stack" data-testid="prq-pix-panel">
                    {!payment?.pix ? (
                      <Button
                        type="button"
                        disabled={busy}
                        onClick={() => void handlePayPix()}
                        data-testid="prq-generate-pix-btn"
                      >
                        {busy
                          ? t('payments.processing')
                          : t('payments.payment_request.pay_pix_btn')}
                      </Button>
                    ) : (
                      <div className="kv-stack" data-testid="prq-pix-details">
                        <h2>{t('payments.pix_title')}</h2>
                        <p className="kv-muted">{t('payments.pix_instructions')}</p>
                        {pixQrDataUri ? (
                          <img
                            src={pixQrDataUri}
                            alt={t('payments.pix_qr_alt')}
                            width={180}
                            height={180}
                            data-testid="prq-pix-qr"
                          />
                        ) : null}
                        {pixSecondsLeft !== null ? (
                          <p data-testid="prq-pix-countdown">
                            {pixSecondsLeft > 0
                              ? t('payments.pix_countdown', {
                                  time: formatCountdown(pixSecondsLeft),
                                })
                              : t('payments.pix_expired')}
                          </p>
                        ) : null}
                        {payment.pix.copy_paste ? (
                          <div className="kv-stack">
                            <Field
                              label={t('payments.pix_copy_paste_label')}
                              value={payment.pix.copy_paste}
                              readOnly
                              data-testid="prq-pix-copy-paste"
                            />
                            <Button
                              type="button"
                              variant="secondary"
                              onClick={() => void handleCopyPix()}
                              data-testid="prq-pix-copy-btn"
                            >
                              {t('payments.pix_copy_btn')}
                            </Button>
                            {copiedNotice ? (
                              <p role="status" data-testid="prq-pix-copied-notice">
                                {copiedNotice}
                              </p>
                            ) : null}
                          </div>
                        ) : null}
                        <p role="status" className="kv-muted">
                          {t('payments.payment_request.waiting_confirmation')}
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <form className="kv-stack" onSubmit={(e) => void handlePayCard(e)} data-testid="prq-card-form">
                    <p className="kv-muted">{t('payments.card_security_notice')}</p>

                    {savedCards.length > 0 ? (
                      <div className="kv-stack">
                        <div className="kv-row">
                          <Button
                            type="button"
                            variant={cardMode === 'saved' ? 'primary' : 'secondary'}
                            onClick={() => setCardMode('saved')}
                          >
                            {t('payments.card_use_saved')}
                          </Button>
                          <Button
                            type="button"
                            variant={cardMode === 'new' ? 'primary' : 'secondary'}
                            onClick={() => setCardMode('new')}
                          >
                            {t('payments.card_use_new')}
                          </Button>
                        </div>
                        {cardMode === 'saved' ? (
                          <ul className="kv-plain kv-stack">
                            {savedCards.map((card) => (
                              <li key={card.card_id}>
                                <label className="kv-row">
                                  <input
                                    type="radio"
                                    name="saved_card_choice"
                                    value={card.card_id}
                                    disabled={card.is_expired}
                                    checked={selectedCardId === card.card_id}
                                    onChange={() => setSelectedCardId(card.card_id)}
                                  />
                                  <span>
                                    {t('payments.card_saved_item', {
                                      brand: card.brand,
                                      last4: card.last4,
                                      expMonth: String(card.exp_month).padStart(2, '0'),
                                      expYear: String(card.exp_year),
                                    })}
                                  </span>
                                </label>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    ) : null}

                    {cardMode === 'new' ? (
                      <div className="kv-stack">
                        <Field
                          label={t('payments.card_number_label')}
                          value={cardNumber}
                          onChange={(e) => setCardNumber(e.target.value)}
                          autoComplete="cc-number"
                        />
                        <Field
                          label={t('payments.card_holder_label')}
                          value={cardHolder}
                          onChange={(e) => setCardHolder(e.target.value)}
                          autoComplete="cc-name"
                        />
                        <Field
                          label={t('payments.card_expiry_label')}
                          value={cardExpiry}
                          onChange={(e) => setCardExpiry(e.target.value)}
                          autoComplete="cc-exp"
                        />
                        <Field
                          label={t('payments.card_cvv_label')}
                          value={cardCvv}
                          onChange={(e) => setCardCvv(e.target.value)}
                          autoComplete="cc-csc"
                        />
                        <label className="kv-row">
                          <input
                            type="checkbox"
                            checked={saveCard}
                            onChange={(e) => setSaveCard(e.target.checked)}
                          />
                          <span>{t('payments.consent_save_card')}</span>
                        </label>
                        {saveCard ? (
                          <label className="kv-row">
                            <input
                              type="checkbox"
                              checked={consentFee}
                              onChange={(e) => setConsentFee(e.target.checked)}
                            />
                            <span>{t('payments.consent_fee_on_saved_card')}</span>
                          </label>
                        ) : null}
                      </div>
                    ) : null}

                    <Button type="submit" disabled={busy} data-testid="prq-pay-card-btn">
                      {busy
                        ? t('payments.processing')
                        : t('payments.payment_request.pay_card_btn')}
                    </Button>
                  </form>
                )}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}

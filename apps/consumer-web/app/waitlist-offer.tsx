import { useEffect, useId, useRef, useState } from 'react';
import { t } from '@koovela/i18n';
import { formatCountdown } from '@koovela/sdk/otp';
import { acceptOffer, dismissOffer, type Offer } from '@koovela/sdk/waitlist';
import { offerClosedReason, offerDeposit, offerSecondsLeft, offerStart, offerSummary, type OfferClosed } from '@koovela/sdk/waitlist-offer';
import { Button } from '@koovela/ui-web';
import { publicOriginFromLocation } from './host.ts';

interface Props {
  readonly offer: Offer;
  readonly onClosed: (reason: OfferClosed | 'dismissed') => void;
  readonly onError: (message: string) => void;
  readonly onLogin: () => void;
}

/** Vaga aberta para quem está na fila (W19, Figma 220:4035): até três horários, o prazo e a escolha. */
export function OfferCard({ offer, onClosed, onError, onLogin }: Props) {
  const id = useId();
  const [choice, setChoice] = useState(offer.options[0]?.start_at ?? '');
  const [secondsLeft, setSecondsLeft] = useState(() => offerSecondsLeft(offer));
  const [busy, setBusy] = useState<'accept' | 'dismiss' | null>(null);
  /** Uma chave por horário: tocar duas vezes não abre duas reservas. */
  const keys = useRef(new Map<string, string>());
  const closed = useRef(onClosed);
  closed.current = onClosed;

  useEffect(() => {
    const tick = () => {
      const left = offerSecondsLeft(offer);
      setSecondsLeft(left);
      if (left === 0) {
        clearInterval(timer);
        closed.current('expired');
      }
    };
    const timer = setInterval(tick, 1000);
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
    setBusy('accept');
    const key = keys.current.get(choice) ?? globalThis.crypto.randomUUID();
    keys.current.set(choice, key);
    const r = await acceptOffer(offer.offer_id, { start_at: choice, channel: 'consumer_web' }, { headers: { 'Idempotency-Key': key } }).catch(() => null);
    if (r?.status === 201) {
      window.location.assign(`${publicOriginFromLocation(window.location)}/${offer.business_slug}/agendar?reserva=${r.data.appointment_id}`);
      return;
    }
    setBusy(null);
    if (r) refused(r.status, r.data);
    else onError(t('waitlist.failed'));
  }

  async function dismiss() {
    setBusy('dismiss');
    const r = await dismissOffer(offer.offer_id).catch(() => null);
    setBusy(null);
    if (r?.status === 204) onClosed('dismissed');
    else if (r) refused(r.status, r.data);
    else onError(t('waitlist.failed'));
  }

  const deposit = offerDeposit(offer);
  return (
    <section className="kv-offer kv-stack" aria-labelledby={`${id}-title`}>
      <div className="kv-offer-head">
        <h2 id={`${id}-title`}>{t('waitlist.offer_title', { count: offer.options.length })}</h2>
        <span role="timer" aria-label={t('waitlist.offer_time_left')}>
          {t('waitlist.offer_expires', { time: formatCountdown(secondsLeft) })}
        </span>
      </div>
      <p>
        {offerSummary(offer)}
        {deposit ? `. ${t('waitlist.offer_deposit', { value: deposit })}` : null}
      </p>
      <div className="kv-offer-options" role="radiogroup" aria-label={t('waitlist.offer_options')}>
        {offer.options.map((o) => (
          <label key={o.offer_id} className="kv-offer-option">
            <input type="radio" name={id} value={o.start_at} checked={choice === o.start_at} disabled={busy !== null} onChange={() => setChoice(o.start_at)} />
            <span>
              <strong>{offerStart(o, offer.timezone)}</strong>
              <small>{t('waitlist.with', { name: o.professional_name })}</small>
            </span>
          </label>
        ))}
      </div>
      <div className="kv-row">
        <Button type="button" loading={busy === 'accept'} disabled={busy !== null || secondsLeft === 0} onClick={() => void accept()}>
          {t('waitlist.offer_accept')}
        </Button>
        <Button type="button" variant="secondary" loading={busy === 'dismiss'} disabled={busy !== null} onClick={() => void dismiss()}>
          {t('waitlist.offer_dismiss')}
        </Button>
      </div>
    </section>
  );
}

import { useEffect, useId, useState } from 'react';
import { t } from '@koovela/i18n';
import { OFFER_OPTIN_CHANNELS, OFFER_OPTIN_TEXT, toggleOfferChannel } from '@koovela/sdk/offer-optin';
import { listOfferOptins, setOfferOptins, unsubscribeOfferOptin, type OfferChannel, type OfferOptin } from '@koovela/sdk/waitlist';
import { Alert, Button, Chip } from '@koovela/ui-web';

/**
 * Pergunta da confirmação (W14, Figma 220:4183; REQ-FIL-040/041): sem resposta é "não". Não aparece em saúde, com a
 * função desligada nem para quem já aceitou.
 */
export function OfferOptinQuestion({ businessId }: { readonly businessId: string }) {
  const id = useId();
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
    const r = await setOfferOptins({ business_id: businessId, channels: [...channels], text_version: OFFER_OPTIN_TEXT.confirmation, device: 'consumer_web' }).catch(() => null);
    setState(r?.status === 200 ? 'accepted' : 'asking');
    if (r?.status !== 200) setError(t('offer_optin.failed'));
  }

  if (!offer || state === 'declined') return null;
  if (state === 'accepted') return <Alert tone="success" title={t('offer_optin.accepted')} />;
  return (
    <section className="kv-panel kv-stack kv-offer-optin" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`}>{t('offer_optin.question')}</h3>
      <p className="kv-muted">{t('offer_optin.question_body', { business: offer.business_name })}</p>
      <div className="kv-row" role="group" aria-labelledby={`${id}-where`}>
        <span id={`${id}-where`} className="kv-muted">
          {t('offer_optin.where')}
        </span>
        {OFFER_OPTIN_CHANNELS.map((c) => (
          <Chip key={c} label={t(`offer_optin.channel_${c}`)} selected={channels.includes(c)} onClick={() => pick(c)} />
        ))}
      </div>
      {error ? <Alert tone="error" title={error} /> : null}
      <div className="kv-offer-optin-actions">
        <Button type="button" variant="secondary" disabled={state === 'saving'} onClick={() => setState('declined')}>
          {t('offer_optin.decline')}
        </Button>
        <Button type="button" variant="dark" loading={state === 'saving'} disabled={state === 'saving'} onClick={() => void accept()}>
          {t('offer_optin.accept')}
        </Button>
      </div>
    </section>
  );
}

/**
 * Seção "Ofertas" de Notificações (W20 v2, Figma 220:4269; REQ-FIL-041): cada canal liga e desliga na hora. O link de
 * descadastro das ofertas chega aqui com `sair`, e vale sem login.
 */
export function OfferOptinSettings({ unsubscribe }: { readonly unsubscribe: string | null }) {
  const id = useId();
  const [offers, setOffers] = useState<readonly OfferOptin[]>([]);
  const [notice, setNotice] = useState<{ readonly tone: 'success' | 'error'; readonly text: string } | null>(null);

  useEffect(() => {
    void (async () => {
      if (unsubscribe) {
        const r = await unsubscribeOfferOptin(unsubscribe).catch(() => null);
        setNotice(r?.status === 204 ? { tone: 'success', text: t('offer_optin.unsubscribed') } : { tone: 'error', text: t('offer_optin.unsubscribe_failed') });
      }
      const list = await listOfferOptins().catch(() => null);
      if (list?.status === 200) setOffers(list.data.items);
    })();
  }, [unsubscribe]);

  async function toggle(offer: OfferOptin, channel: OfferChannel) {
    const swap = (channels: OfferChannel[]) => setOffers((all) => all.map((o) => (o.business_id === offer.business_id ? { ...o, channels } : o)));
    const channels = toggleOfferChannel(offer.channels, channel);
    setNotice(null);
    swap(channels);
    const r = await setOfferOptins({ business_id: offer.business_id, channels, text_version: OFFER_OPTIN_TEXT.profile, device: 'consumer_web' }).catch(() => null);
    if (r?.status === 200) return;
    swap(offer.channels);
    setNotice({ tone: 'error', text: t('offer_optin.failed') });
  }

  if (offers.length === 0 && !notice) return null;
  return (
    <section className="kv-panel kv-stack kv-offer-optin" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{t('offer_optin.title')}</h2>
      {notice ? <Alert tone={notice.tone} title={notice.text} /> : null}
      {offers.length > 0 ? <p className="kv-muted">{t('offer_optin.body_web')}</p> : null}
      {offers.map((o) => (
        <div key={o.business_id} className="kv-offer-optin-row" role="group" aria-label={o.business_name}>
          <span>{o.business_name}</span>
          <div className="kv-chips">
            {OFFER_OPTIN_CHANNELS.map((c) => {
              const label = t(`offer_optin.channel_${c}`);
              return <Chip key={c} label={label} aria-label={t('offer_optin.channel_of', { channel: label, business: o.business_name })} selected={o.channels.includes(c)} onClick={() => void toggle(o, c)} />;
            })}
          </div>
        </div>
      ))}
    </section>
  );
}

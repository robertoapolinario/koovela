import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { Button, OtpField } from '@koovela/ui-web';
import { getConsumerProfile, listMySessions, requestAccountDeletion, requestDeletionOtp, revokeMySession, type ConsumerProfile, type ListMySessions200 } from '@koovela/sdk/identity';
import lock from '../assets/lock.svg';

/**
 * W20 · Perfil e notificações (Figma 50:980; spec 003 US8, T082): dados pessoais mascarados, aparelhos
 * conectados (encerrar) e "Excluir conta" com OTP em até 3 cliques (SC-008). Notificações (011), meios
 * de pagamento (012), favoritos (031) e "Baixar meus dados" (022) entram com as specs donas.
 */
type Problem = { code?: string; detail?: string };
export const meta = () => [{ title: `${t('profile.title')} · Koovela` }];
const fmt = (iso: string) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('');

export default function Profile() {
  const navigate = useNavigate();
  const careOn = useFlag('engagement.care_notes');
  const [me, setMe] = useState<ConsumerProfile | null>();
  const [devices, setDevices] = useState<ListMySessions200['items']>([]);
  const [notice, setNotice] = useState<string>();
  const [deleting, setDeleting] = useState<{ challenge?: string; code: string; future: boolean; error?: string }>();
  const load = useCallback(async () => {
    try {
      const r = await getConsumerProfile();
      setMe(r.status === 200 ? r.data : null);
      const d = await listMySessions();
      if (d.status === 200) setDevices(d.data.items);
    } catch {
      setMe(null);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function startDelete() {
    setDeleting({ code: '', future: false });
    const r = await requestDeletionOtp();
    setDeleting((s) => ({ code: s?.code ?? '', future: false, ...(r.status === 202 ? { challenge: r.data.challenge_id } : { error: (r.data as Problem).detail ?? t('auth.otp.error') }) }));
  }
  async function confirmDelete() {
    if (!deleting?.challenge) return;
    const r = await requestAccountDeletion({ challenge_id: deleting.challenge, code: deleting.code, ...(deleting.future ? { acknowledge_future_appointments: true } : {}) });
    if (r.status === 202) return void navigate('/', { replace: true });
    const p = r.data as Problem;
    if (p.code === 'identity.future_appointments') setDeleting({ challenge: deleting.challenge, code: deleting.code, future: true });
    else setDeleting({ ...deleting, error: p.detail ?? t('auth.otp.error') });
  }

  return (
    <section className="kv-profile" data-screen-code="W20">
      {me === null ? (
        <p>
          {t('profile.logged_out')} <a href={`/entrar?modo=login&volta=${encodeURIComponent('/profile')}`}>{t('profile.login')}</a>
        </p>
      ) : null}
      {me ? (
        <div className="kv-profile-head">
          <span className="kv-avatar kv-avatar-lg" aria-hidden="true">
            {initials(me.name)}
          </span>
          <div>
            <h1>{me.name}</h1>
            <p className="kv-muted">{t('profile.verified', { phone: me.phone_masked })}</p>
          </div>
        </div>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {me ? (
        <div className="kv-panel kv-stack">
          <h2>{t('profile.personal')}</h2>
          <dl className="kv-profile-grid">
            <div>
              <dt>{t('auth.otp.name')}</dt>
              <dd>{me.name}</dd>
            </div>
            <div>
              <dt>{t('auth.stage2.email')}</dt>
              <dd>{me.email ?? '—'}</dd>
            </div>
            <div>
              <dt>{t('auth.stage2.cpf')}</dt>
              <dd>{me.cpf_masked ?? '—'}</dd>
            </div>
            <div>
              <dt>{t('auth.stage2.birth_date')}</dt>
              <dd>{me.birth_date ?? '—'}</dd>
            </div>
          </dl>
          {me.profile_stage === 1 ? <a href={`/perfil/etapa-2?volta=${encodeURIComponent('/profile')}`}>{t('auth.stage2.title')}</a> : null}
        </div>
      ) : null}
      {me ? (
        <div className="kv-panel kv-stack">
          <h2>{t('payments.saved_cards_title')}</h2>
          <p className="kv-muted">{t('payments.saved_cards_subtitle')}</p>
          <p>
            <Link to="/perfil/pagamentos" className="kv-auth-link" data-testid="profile-payments-link">
              {t('payments.profile_link')}
            </Link>
          </p>
        </div>
      ) : null}
      {me && careOn ? (
        <div className="kv-panel kv-stack">
          <h2>{t('care.consent.manage_title')}</h2>
          <p className="kv-muted">{t('care.consent.manage_subtitle')}</p>
          <p>
            <Link to="/perfil/anotacoes" className="kv-auth-link" data-testid="profile-care-consents-link">
              {t('care.consent.profile_link')}
            </Link>
          </p>
        </div>
      ) : null}
      {me ? (
        <div className="kv-panel kv-stack">
          <h2>{t('profile.devices_title')}</h2>
          <p className="kv-muted">{t('profile.devices_subtitle')}</p>
          <ul className="kv-plain kv-stack">
            {devices.map((d) => (
              <li key={d.session_id} className="kv-device" data-testid="device">
                <span className="kv-cell-text">
                  <strong>
                    {d.device_name ?? t('profile.unknown_device')}
                    {d.country ? ` · ${d.country}` : ''}
                  </strong>
                  <small>{d.current ? t('profile.this_device') : t('profile.last_used', { date: fmt(d.last_used_at) })}</small>
                </span>
                {!d.current ? (
                  <button
                    type="button"
                    className="kv-link-button"
                    onClick={() =>
                      void revokeMySession(d.session_id).then(async () => {
                        setNotice(t('profile.ended'));
                        await load();
                      })
                    }
                  >
                    {t('profile.end')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {me ? (
        <div className="kv-panel kv-privacy">
          <img src={lock} alt="" width={18} height={18} />
          <span>{t('profile.privacy_bar')}</span>
          <button type="button" className="kv-link-button kv-danger" onClick={() => void startDelete()}>
            {t('profile.delete')}
          </button>
        </div>
      ) : null}
      {deleting ? (
        <div className="kv-panel kv-stack" role="region" aria-label={t('profile.delete_title')}>
          <h2>{t('profile.delete_title')}</h2>
          <p className="kv-muted">{t('profile.delete_text')}</p>
          <OtpField value={deleting.code} onChange={(code) => setDeleting({ ...deleting, code })} />
          {deleting.future ? <p>{t('profile.delete_future')}</p> : null}
          {deleting.error ? <p role="alert">{deleting.error}</p> : null}
          <Button type="button" onClick={() => void confirmDelete()} disabled={!deleting.challenge || deleting.code.length !== 6}>
            {deleting.future ? t('profile.delete_future_confirm') : t('profile.delete_confirm')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

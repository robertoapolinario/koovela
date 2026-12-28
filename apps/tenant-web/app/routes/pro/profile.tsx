/* eslint-disable i18next/no-literal-string */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { apiBaseFromHost } from '@koovela/sdk';
import { Button, Field } from '@koovela/ui-web';
import { getMyProProfile, updateMyProProfile, uploadMyProPhoto, type SelfProProfile } from '@koovela/sdk/workforce';
import { problemDetail } from '../../business.ts';

interface PortfolioItem {
  photo_id: string;
  url: string;
  caption: string | null;
  state: 'pending' | 'approved' | 'rejected';
}

const STATE_LABEL: Record<PortfolioItem['state'], string> = {
  pending: 'Pendente',
  approved: 'Aprovada',
  rejected: 'Recusada',
};

const apiBase = () => (typeof window !== 'undefined' ? apiBaseFromHost(window.location.hostname, window.location.protocol) : '');

/** KD5 · Meu perfil profissional (spec 007 US7, D44, Figma 51:516): bio, especialidades, foto própria e portfólio (até 30 fotos). */
export const meta = () => [{ title: `${t('workforce.pro_profile_title')} · Koovela` }];

export default function ProProfilePage() {
  const reviewsOn = useFlag('engagement.reviews');
  const [profile, setProfile] = useState<SelfProProfile>();
  const [bio, setBio] = useState('');
  const [specialties, setSpecialties] = useState('');
  const [consent, setConsent] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [portfolio, setPortfolio] = useState<PortfolioItem[]>([]);
  const [portfolioCount, setPortfolioCount] = useState(0);
  const [portfolioFile, setPortfolioFile] = useState<File | null>(null);
  const [portfolioCaption, setPortfolioCaption] = useState('');
  const [portfolioConsent, setPortfolioConsent] = useState(false);

  const load = useCallback(async () => {
    const r = await getMyProProfile().catch(() => undefined);
    if (r?.status === 200) {
      setProfile(r.data);
      setBio(r.data.bio ?? '');
      setSpecialties(r.data.specialties.join(', '));
      setConsent(Boolean(r.data.image_consent_at));
    }
    const pr = await fetch(`${apiBase()}/v1/pro/portfolio`, { credentials: 'include' })
      .then((res) => (res.ok ? (res.json() as Promise<{ items: PortfolioItem[]; count: number }>) : undefined))
      .catch(() => undefined);
    if (pr) {
      setPortfolio(pr.items);
      setPortfolioCount(pr.count);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    setNotice(undefined);
    const list = specialties.split(',').map((s) => s.trim()).filter(Boolean);
    const r = await updateMyProProfile({ bio: bio.trim() || null, specialties: list });
    if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    setNotice(t('workforce.profile_saved'));
    await load();
  }

  async function submitPhoto(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setError(undefined);
    setNotice(undefined);
    const r = await uploadMyProPhoto({ file, consent });
    if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    setFile(null);
    setNotice(t('workforce.profile_saved'));
    await load();
  }

  async function submitPortfolioPhoto(e: React.FormEvent) {
    e.preventDefault();
    if (!portfolioFile) return;
    setError(undefined);
    setNotice(undefined);
    const fd = new FormData();
    fd.append('file', portfolioFile);
    fd.append('consent', String(portfolioConsent));
    fd.append('consent_text_version', 'v1');
    if (portfolioCaption.trim()) fd.append('caption', portfolioCaption.trim());
    const res = await fetch(`${apiBase()}/v1/pro/portfolio`, { method: 'POST', credentials: 'include', body: fd }).catch(() => undefined);
    if (!res || !res.ok) return setError('Não foi possível enviar a foto do portfólio. Confirme a autorização de imagem.');
    setPortfolioFile(null);
    setPortfolioCaption('');
    setPortfolioConsent(false);
    setNotice('Foto enviada ao portfólio.');
    await load();
  }

  async function removePortfolioPhoto(photoId: string) {
    await fetch(`${apiBase()}/v1/pro/portfolio/${encodeURIComponent(photoId)}`, { method: 'DELETE', credentials: 'include' }).catch(() => undefined);
    await load();
  }

  return (
    <section className="kv-stack" data-screen-code="KD5">
      <h1>{t('workforce.pro_profile_title')}</h1>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {profile ? <p className="kv-muted">{profile.display_name}</p> : null}
      <Link to="/pro/profile/payee">{t('payments.payee.profile_link')}</Link>
      {reviewsOn ? <Link to="/pro/profile/reviews">{t('review.own_title')}</Link> : null}

      <form className="kv-panel kv-stack" onSubmit={saveProfile}>
        <label className="kv-field">
          <span>{t('workforce.pro_bio')}</span>
          <textarea className="kv-select" rows={3} maxLength={500} value={bio} onChange={(e) => setBio(e.target.value)} />
        </label>
        <Field label={t('workforce.specialties')} name="pro_specialties" value={specialties} onChange={(e) => setSpecialties(e.target.value)} />
        <Button type="submit">{t('workforce.save_profile')}</Button>
      </form>

      <form className="kv-panel kv-stack" onSubmit={submitPhoto}>
        <h2>{t('workforce.pro_photo_url')}</h2>
        {profile?.photo_url ? <img src={profile.photo_url} alt={profile.display_name} width={96} height={96} /> : null}
        <label className="kv-field">
          <span>{t('workforce.pro_photo_url')}</span>
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <label className="kv-row">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>{t('workforce.pro_photo_consent')}</span>
        </label>
        <Button type="submit" variant="secondary" disabled={!file}>
          {t('workforce.upload_photo')}
        </Button>
      </form>

      <section className="kv-panel kv-stack" aria-labelledby="portfolio-heading">
        <h2 id="portfolio-heading">Portfólio ({portfolioCount}/30)</h2>
        <p className="kv-muted">
          Envie até 30 fotos. Os metadados de localização (EXIF) são removidos automaticamente e as fotos passam por aprovação antes de aparecer na vitrine.
        </p>
        <form className="kv-stack" onSubmit={submitPortfolioPhoto}>
          <label className="kv-field">
            <span>Foto do portfólio</span>
            <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setPortfolioFile(e.target.files?.[0] ?? null)} />
          </label>
          <Field label="Legenda (opcional)" name="portfolio_caption" maxLength={140} value={portfolioCaption} onChange={(e) => setPortfolioCaption(e.target.value)} />
          <label className="kv-row">
            <input type="checkbox" checked={portfolioConsent} onChange={(e) => setPortfolioConsent(e.target.checked)} />
            <span>Declaro que possuo autorização de uso de imagem (versão v1).</span>
          </label>
          <Button type="submit" variant="secondary" disabled={!portfolioFile || !portfolioConsent || portfolioCount >= 30}>
            Adicionar ao portfólio
          </Button>
        </form>
        {portfolio.length > 0 ? (
          <ul className="kv-stack">
            {portfolio.map((item) => (
              <li key={item.photo_id} className="kv-row">
                <img src={item.url} alt={item.caption ?? 'Foto do portfólio'} width={64} height={64} />
                <span>{item.caption ?? 'Sem legenda'} · {STATE_LABEL[item.state]}</span>
                <Button type="button" variant="secondary" onClick={() => void removePortfolioPhoto(item.photo_id)}>
                  Remover
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </section>
  );
}

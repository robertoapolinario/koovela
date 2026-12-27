import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { Button, Field } from '@koovela/ui-web';
import { getMyProProfile, updateMyProProfile, uploadMyProPhoto, type SelfProProfile } from '@koovela/sdk/workforce';
import { problemDetail } from '../../business.ts';

/** KD5 · Meu perfil profissional (spec 007 US7, D44): bio, especialidades e foto própria com consentimento. */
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

  const load = useCallback(async () => {
    const r = await getMyProProfile().catch(() => undefined);
    if (r?.status === 200) {
      setProfile(r.data);
      setBio(r.data.bio ?? '');
      setSpecialties(r.data.specialties.join(', '));
      setConsent(Boolean(r.data.image_consent_at));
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
    </section>
  );
}

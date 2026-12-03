import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { getPageVisits, getQr, updateBusiness } from '@koovela/sdk/business';
import { SettingsTabs } from '../components/SettingsTabs.tsx';
import { problemDetail, useCurrentBusiness } from '../business.ts';

/**
 * P26 · Configurações, link e QR (Figma 15:3294; spec 005 US3/US4, T042; REQ-NEG-041/044/045/050/056/057):
 * link do negócio e de cada filial (`?src=link`), QR para tela e impressão (`?src=qr`), visitas por origem
 * nos últimos 30 dias e o perfil público: slug (só em rascunho), descrição, logo e capa e, em saúde, o
 * sinal (`[D48]`). O link por profissional do protótipo é da 007.
 */
export const meta = () => [{ title: `${t('business.link.title')} · Koovela` }];

const SITE = typeof window !== 'undefined' && window.location.hostname.endsWith('koovela.com') ? (/-stg\.koovela\.com$/.test(window.location.hostname) || window.location.hostname.includes('staging') ? 'https://staging.koovela.com' : 'https://koovela.com') : 'http://koovela.localhost';
const SOURCES = ['link', 'qr', 'direct'] as const;
const dayIso = (d: Date) => d.toISOString().slice(0, 10);
const brl = (amountInCents: bigint) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(amountInCents) / 100);

export default function SettingsLinkQr() {
  const { business, branches, reload } = useCurrentBusiness();
  const [branchId, setBranchId] = useState<string>('');
  const [svg, setSvg] = useState<string>();
  const [visits, setVisits] = useState<Record<string, number>>({});
  const [copied, setCopied] = useState(false);
  const [desc, setDesc] = useState('');
  const [slug, setSlug] = useState('');
  const [deposit, setDeposit] = useState('');
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const branch = branches.find((b) => b.branch_id === branchId);

  useEffect(() => {
    if (!business) return;
    setDesc(business.description ?? '');
    setSlug(business.slug);
    setDeposit(business.health_deposit_cents ? (Number(business.health_deposit_cents) / 100).toFixed(2) : '');
    void (async () => {
      const q = await getQr(business.business_id, { ...(branchId ? { branch_id: branchId } : {}), format: 'svg' });
      if (q.status === 200) setSvg(q.data as unknown as string);
      const to = new Date();
      const from = new Date(to.getTime() - 30 * 86_400_000);
      const v = await getPageVisits(business.business_id, { from: dayIso(from), to: dayIso(to) });
      if (v.status === 200) {
        const sum: Record<string, number> = { link: 0, qr: 0, direct: 0 };
        for (const i of v.data.items) if (!branchId || i.branch_id === branchId) sum[i.source] = (sum[i.source] ?? 0) + i.visits;
        setVisits(sum);
      }
    })();
  }, [business, branchId]);

  if (!business)
    return (
      <section data-screen-code="P26">
        <SettingsTabs />
        <p className="kv-muted">{t('business.loading')}</p>
      </section>
    );
  const link = `${SITE}/${business.slug}${branch?.slug ? `/${branch.slug}` : ''}?src=link`;

  async function copy() {
    await navigator.clipboard?.writeText(link).catch(() => undefined);
    setCopied(true);
  }
  async function download(format: 'svg' | 'pdf') {
    const r = await getQr(business!.business_id, { ...(branchId ? { branch_id: branchId } : {}), format });
    if (r.status !== 200) return setError(t('business.error'));
    const blob = format === 'pdf' ? new Blob([r.data as unknown as ArrayBuffer], { type: 'application/pdf' }) : new Blob([r.data as unknown as string], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `qr-${business!.slug}.${format}`;
    a.click();
  }
  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    const patch: Record<string, unknown> = { description: desc || null };
    if (business!.state === 'draft' && slug !== business!.slug) patch.slug = slug;
    if (business!.price_display === 'never') patch.health_deposit_cents = deposit ? Math.round(Number(deposit.replace(',', '.')) * 100) : null;
    const r = await updateBusiness(business!.business_id, patch as never);
    if (r.status !== 200) return setError(problemDetail(r.data, t('business.error')));
    setNotice(t('business.link.saved'));
    await reload();
  }

  return (
    <section className="kv-stack" data-screen-code="P26">
      <div className="kv-team-head">
        <div>
          <h1>{t('business.settings.title')}</h1>
          <p className="kv-muted">{t('business.link.subtitle')}</p>
        </div>
      </div>
      <SettingsTabs />
      <div className="kv-split">
        <div className="kv-stack">
          <section className="kv-panel kv-stack" aria-labelledby="link-title">
            <h2 id="link-title">{branch ? t('business.link.branch_link') : t('business.link.business_link')}</h2>
            {branches.length > 1 ? (
              <select className="kv-select" aria-label={t('business.link.which')} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">{t('business.link.whole_business')}</option>
                {branches
                  .filter((b) => b.slug && b.state !== 'closed')
                  .map((b) => (
                    <option key={b.branch_id} value={b.branch_id}>
                      {b.name}
                    </option>
                  ))}
              </select>
            ) : null}
            <div className="kv-row">
              <code className="kv-link-box" data-testid="share-link">
                {link}
              </code>
              <Button type="button" variant="secondary" onClick={() => void copy()}>
                {copied ? t('business.link.copied') : t('business.link.copy')}
              </Button>
            </div>
            <p className="kv-muted">{t('business.link.hint')}</p>
            <dl className="kv-stats" aria-label={t('business.link.visits_title')}>
              {SOURCES.map((s) => (
                <div key={s}>
                  <dt>{t(`business.link.source_${s}`)}</dt>
                  <dd data-testid={`visits-${s}`}>{visits[s] ?? 0}</dd>
                </div>
              ))}
            </dl>
          </section>
          <form className="kv-panel kv-stack" aria-labelledby="profile-title" onSubmit={saveProfile}>
            <h2 id="profile-title">{t('business.link.public_profile')}</h2>
            <Field label={t('business.link.slug')} name="slug" value={slug} disabled={business.state !== 'draft'} onChange={(e) => setSlug(e.target.value.toLowerCase())} aria-describedby="slug-lock" />
            <p id="slug-lock" className="kv-auth-terms">
              {business.state === 'draft' ? t('business.link.slug_draft') : t('business.link.slug_locked')}
            </p>
            <label className="kv-field">
              <span>{t('business.link.description')}</span>
              <textarea className="kv-textarea" maxLength={1000} rows={4} value={desc} onChange={(e) => setDesc(e.target.value)} />
            </label>
            {business.price_display === 'never' ? (
              <>
                <Field label={t('business.link.deposit')} name="deposit" inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} aria-describedby="deposit-hint" />
                <p id="deposit-hint" className="kv-auth-terms">
                  {deposit ? t('business.link.deposit_hint_value', { value: brl(BigInt(Math.round(Number(deposit.replace(',', '.')) * 100))) }) : t('business.link.deposit_hint')}
                </p>
              </>
            ) : null}
            <Button type="submit">{t('business.link.save')}</Button>
          </form>
        </div>
        <aside className="kv-qr-card" aria-labelledby="qr-title">
          <p className="kv-brand-lg">{t('shell.brand')}</p>
          <h2 id="qr-title">{t('business.link.qr_title', { name: business.name })}</h2>
          {/* O SVG vem do nosso servidor (qrcode), sem entrada do usuário. */}
          {svg ? <div className="kv-qr" role="img" aria-label={t('business.link.qr_alt')} dangerouslySetInnerHTML={{ __html: svg }} /> : null}
          <p className="kv-muted">{t('business.link.qr_hint')}</p>
          <div className="kv-row">
            <Button type="button" variant="secondary" onClick={() => void download('svg')}>
              {t('business.link.download_svg')}
            </Button>
            <Button type="button" onClick={() => void download('pdf')}>
              {t('business.link.print')}
            </Button>
          </div>
        </aside>
      </div>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}

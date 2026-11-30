import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button } from '@koovela/ui-web';
import { getReadiness, publishBusiness, unpublishBusiness } from '@koovela/sdk/business';
import { problemDetail, useCurrentBusiness } from '../business.ts';

/**
 * P01 · Dashboard, parte da configuração (Figma 10:126; spec 005 US4, T028; REQ-NEG-015/016): a lista de
 * passos com estado (feito, pendente, opcional) e o que falta para publicar; publicar e despublicar.
 * Os indicadores da agenda do protótipo chegam com as specs 009 e 023.
 */
export const meta = () => [{ title: `${t('business.dashboard.title')} · Koovela` }];

type Req = { key: string; state: 'done' | 'pending' | 'optional'; blocking: boolean };
type Readiness = { can_publish: boolean; requirements: Req[]; payment_mode: 'online_and_on_site' | 'on_site_only' };

export default function Dashboard() {
  const { business, reload } = useCurrentBusiness();
  const [r, setR] = useState<Readiness>();
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const load = useCallback(async () => {
    if (!business) return;
    const x = await getReadiness(business.business_id);
    if (x.status === 200) setR(x.data as unknown as Readiness);
  }, [business]);
  useEffect(() => {
    void load();
  }, [load]);

  if (business === undefined)
    return (
      <section data-screen-code="P01">
        <p className="kv-muted">{t('business.loading')}</p>
      </section>
    );
  if (business === null)
    return (
      <section className="kv-stack" data-screen-code="P01">
        <h1>{t('business.dashboard.title')}</h1>
        <a className="kv-button" href="/onboarding/o01">
          {t('business.dashboard.start_onboarding')}
        </a>
      </section>
    );

  async function toggle() {
    setError(undefined);
    const x = business!.state === 'published' ? await unpublishBusiness(business!.business_id) : await publishBusiness(business!.business_id);
    if (x.status !== 200) return setError(problemDetail(x.data, t('business.error')));
    setNotice(business!.state === 'published' ? t('business.dashboard.unpublished') : t('business.dashboard.published', { slug: business!.slug }));
    await reload();
    await load();
  }

  return (
    <section className="kv-stack" data-screen-code="P01">
      <div className="kv-team-head">
        <div>
          <h1>{business.name}</h1>
          <p className="kv-muted">{t(`business.state.${business.state}`)}</p>
        </div>
        <Button type="button" onClick={() => void toggle()} disabled={business.state !== 'published' && !r?.can_publish}>
          {business.state === 'published' ? t('business.dashboard.unpublish') : t('business.dashboard.publish')}
        </Button>
      </div>
      <section className="kv-panel kv-stack" aria-labelledby="setup-title" data-testid="setup-checklist">
        <h2 id="setup-title">{t('business.dashboard.setup')}</h2>
        <ul className="kv-plain kv-stack">
          {(r?.requirements ?? []).map((q) => (
            <li key={q.key} className="kv-device" data-testid={`req-${q.key}`}>
              <span className="kv-badge" data-status={q.state === 'done' ? 'confirmed' : q.state === 'pending' ? 'pending' : 'neutral'}>
                {t(`business.dashboard.req_state_${q.state}`)}
              </span>
              <span className="kv-cell-text">
                <strong>{t(`business.dashboard.req_${q.key}`)}</strong>
                <small>{t(q.blocking ? 'business.dashboard.blocking' : 'business.dashboard.optional_hint')}</small>
              </span>
            </li>
          ))}
        </ul>
        {r && !r.can_publish ? <p className="kv-info">{t('business.dashboard.missing')}</p> : null}
        {r?.payment_mode === 'on_site_only' ? <p className="kv-muted">{t('business.dashboard.on_site_only')}</p> : null}
      </section>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}

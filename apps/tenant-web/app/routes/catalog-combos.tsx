import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { createCombo, listCombos, listServices, updateCombo, type ComboView, type ServiceView } from '@koovela/sdk/catalog';
import { CatalogTabs } from '../components/catalog/CatalogTabs.tsx';
import { problemDetail, useCurrentBusiness } from '../business.ts';

/**
 * P13 · Combos (Figma 12:1426; spec 006 US4, T037): seleção de 2..5 serviços com preço fixo,
 * intervalo opcional (0..15 min), cálculo imediato de soma avulsa e economia, e aviso caso o preço
 * do combo fique maior ou igual à soma dos preços em alguma filial.
 */
export const meta = () => [{ title: `${t('catalog.combos_title')} · Koovela` }];

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

export default function CatalogCombos() {
  const { business } = useCurrentBusiness();
  const [combos, setCombos] = useState<ComboView[]>([]);
  const [services, setServices] = useState<ServiceView[]>([]);
  const [name, setName] = useState('');
  const [steps, setSteps] = useState<string[]>([]);
  const [gapMin, setGapMin] = useState('0');
  const [price, setPrice] = useState('');
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  const load = useCallback(async (businessId: string) => {
    const [cr, sr] = await Promise.all([
      listCombos({ business_id: businessId }).catch(() => undefined),
      listServices({ business_id: businessId, state: 'active' }).catch(() => undefined),
    ]);
    if (cr?.status === 200 && Array.isArray(cr.data?.items)) setCombos(cr.data.items);
    if (sr?.status === 200 && Array.isArray(sr.data?.items)) setServices(sr.data.items.filter((x) => x.current_version.price_kind === 'fixed'));
  }, []);

  useEffect(() => {
    if (business) void load(business.business_id);
  }, [business, load]);

  if (!business) {
    return (
      <section className="kv-stack" data-screen-code="P13">
        <CatalogTabs />
        <p className="kv-muted">{t('business.loading')}</p>
      </section>
    );
  }

  function toggleStep(id: string) {
    setSteps((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : prev.length < 5 ? [...prev, id] : prev));
  }

  const singleSumCents = steps.reduce((acc, sid) => {
    const s = services.find((x) => x.service_id === sid);
    return acc + BigInt(s?.current_version.price.amount_cents ?? 0);
  }, 0n);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    const cents = BigInt(Math.round(Number(price.replace(',', '.')) * 100));
    const r = await createCombo({
      business_id: business!.business_id,
      name: name.trim(),
      steps,
      gap_min: Number(gapMin),
      price: { amount_cents: Number(cents), currency: 'BRL' },
    } as never);
    if (r.status !== 201) return setError(problemDetail(r.data, t('business.error')));
    setNotice(`${(r.data as ComboView).name} · ${t('catalog.save')}`);
    setName('');
    setSteps([]);
    setGapMin('0');
    setPrice('');
    await load(business!.business_id);
  }

  return (
    <section className="kv-stack" data-screen-code="P13">
      <div className="kv-team-head">
        <div>
          <h1>{t('catalog.combos_title')}</h1>
          <p className="kv-muted">{business.name}</p>
        </div>
      </div>
      <CatalogTabs />
      {business.price_display === 'never' ? <p className="kv-info">{t('catalog.health_internal_notice')}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}

      <div className="kv-split">
        <ul className="kv-plain kv-stack" aria-label={t('catalog.combos_title')}>
          {combos.map((c) => (
            <li key={c.combo_id} className="kv-panel kv-stack" data-testid="combo-row">
              <div className="kv-device">
                <div className="kv-cell-text">
                  <strong>{c.name}</strong>
                  <small>
                    {t('public.duration_min', { min: c.total_duration_min })} · {brl(c.price.amount_cents)}
                    {c.savings ? ` · ${t('public.savings', { value: brl(c.savings.amount_cents) })}` : ''}
                  </small>
                </div>
                <div className="kv-row">
                  <span className="kv-badge" data-status={c.state === 'active' ? 'confirmed' : 'pending'}>
                    {c.state}
                  </span>
                  {c.state === 'active' ? (
                    <button
                      type="button"
                      className="kv-link-button kv-danger"
                      onClick={() => void updateCombo(c.combo_id, { state: 'inactive' }).then(() => load(business.business_id))}
                    >
                      {t('catalog.deactivate')}
                    </button>
                  ) : null}
                </div>
              </div>
              {c.warnings?.includes('catalog.combo_price_above_branch_sum') ? (
                <p className="kv-warning">{t('catalog.combo_above_branch_warning')}</p>
              ) : null}
              <ol className="kv-plain">
                {c.steps.map((st) => (
                  <li key={`${c.combo_id}-${st.position}`} className="kv-muted">
                    {st.position + 1}. {st.name} ({t('public.duration_min', { min: st.duration_min })})
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ul>

        <form className="kv-panel kv-stack" onSubmit={submit}>
          <h2>{t('catalog.new_combo')}</h2>
          <Field label={t('catalog.name')} name="combo_name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          <fieldset className="kv-stack">
            <legend>{t('catalog.combo_steps_legend')}</legend>
            {services.map((s) => (
              <label key={s.service_id} className="kv-check">
                <input type="checkbox" checked={steps.includes(s.service_id)} onChange={() => toggleStep(s.service_id)} />
                <span>
                  {s.name} ({brl(s.current_version.price.amount_cents)})
                </span>
              </label>
            ))}
          </fieldset>
          {steps.length >= 2 ? <p className="kv-muted">{t('catalog.combo_single_sum', { value: brl(singleSumCents) })}</p> : null}
          <Field label={t('catalog.combo_gap')} name="gap_min" type="number" min={0} max={15} step={5} value={gapMin} onChange={(e) => setGapMin(e.target.value)} />
          <Field label={t('catalog.price')} name="combo_price" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          <Button type="submit" disabled={!name.trim() || steps.length < 2 || !price.trim()}>
            {t('catalog.save')}
          </Button>
        </form>
      </div>
    </section>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { createPackage, listCombos, listPackages, listServices, updatePackage, type ComboView, type PackageView, type ServiceView } from '@koovela/sdk/catalog';
import { CatalogTabs } from '../components/catalog/CatalogTabs.tsx';
import { problemDetail, useCurrentBusiness } from '../business.ts';

/**
 * P14 · Pacotes de sessões (Figma 12:1836; spec 006 US5, T043):
 * serviço ou combo incluído, sessões (2..50), validade em dias (30..730), alcance (unidade da compra
 * ou todas as filiais) e regra de devolução pós-CDC; canal derivado automaticamente para saúde (`on_site_only`).
 */
export const meta = () => [{ title: `${t('catalog.packages_title')} · Koovela` }];

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

export default function CatalogPackages() {
  const { business } = useCurrentBusiness();
  const [packages, setPackages] = useState<PackageView[]>([]);
  const [services, setServices] = useState<ServiceView[]>([]);
  const [combos, setCombos] = useState<ComboView[]>([]);
  const [form, setForm] = useState({
    name: '',
    item_kind: 'service' as 'service' | 'combo',
    item_id: '',
    sessions: '5',
    price: '',
    validity_days: '90',
    scope: 'all_branches' as 'purchase_branch' | 'all_branches',
    refund_rule: 'proportional_unused' as 'none' | 'proportional_unused' | 'proportional_minus_fee',
    refund_fee: '',
  });
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  const load = useCallback(async (businessId: string) => {
    const [pr, sr, cr] = await Promise.all([
      listPackages({ business_id: businessId }).catch(() => undefined),
      listServices({ business_id: businessId, state: 'active' }).catch(() => undefined),
      listCombos({ business_id: businessId, state: 'active' }).catch(() => undefined),
    ]);
    if (pr?.status === 200 && Array.isArray(pr.data?.items)) setPackages(pr.data.items);
    if (sr?.status === 200 && Array.isArray(sr.data?.items)) setServices(sr.data.items);
    if (cr?.status === 200 && Array.isArray(cr.data?.items)) setCombos(cr.data.items);
  }, []);

  useEffect(() => {
    if (business) void load(business.business_id);
  }, [business, load]);

  if (!business) {
    return (
      <section className="kv-stack" data-screen-code="P14">
        <CatalogTabs />
        <p className="kv-muted">{t('business.loading')}</p>
      </section>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    const priceCents = BigInt(Math.round(Number(form.price.replace(',', '.')) * 100));
    const feeCents = form.refund_rule === 'proportional_minus_fee' ? BigInt(Math.round(Number(form.refund_fee.replace(',', '.')) * 100)) : undefined;
    const r = await createPackage({
      business_id: business!.business_id,
      name: form.name.trim(),
      item_kind: form.item_kind,
      item_id: form.item_id,
      sessions: Number(form.sessions),
      price: { amount_cents: Number(priceCents), currency: 'BRL' },
      validity_days: Number(form.validity_days),
      scope: form.scope,
      refund_rule: form.refund_rule,
      ...(feeCents !== undefined ? { refund_fee: { amount_cents: Number(feeCents), currency: 'BRL' } } : {}),
    } as never);
    if (r.status !== 201) return setError(problemDetail(r.data, t('business.error')));
    setNotice(`${(r.data as PackageView).name} · ${t('catalog.save')}`);
    setForm({ ...form, name: '', item_id: '', price: '', refund_fee: '' });
    await load(business!.business_id);
  }

  const options = form.item_kind === 'service'
    ? services.map((s) => ({ id: s.service_id, name: s.name }))
    : combos.map((c) => ({ id: c.combo_id, name: c.name }));

  return (
    <section className="kv-stack" data-screen-code="P14">
      <div className="kv-team-head">
        <div>
          <h1>{t('catalog.packages_title')}</h1>
          <p className="kv-muted">{business.name}</p>
        </div>
      </div>
      <CatalogTabs />
      {business.price_display === 'never' ? <p className="kv-info">{t('catalog.health_internal_notice')}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}

      <div className="kv-split">
        <ul className="kv-plain kv-stack" aria-label={t('catalog.packages_title')}>
          {packages.map((p) => (
            <li key={p.package_id} className="kv-panel kv-stack" data-testid="package-row">
              <div className="kv-device">
                <div className="kv-cell-text">
                  <strong>{p.name}</strong>
                  <small>
                    {t('catalog.package_summary', {
                      sessions: t('public.sessions_count', { count: p.sessions }),
                      price: brl(p.price.amount_cents),
                      per_session: t('public.price_per_session', { value: brl(p.price_per_session.amount_cents) }),
                      validity: t('public.validity_days', { days: p.validity_days }),
                    })}
                  </small>
                </div>
                <div className="kv-row">
                  <span className="kv-badge" data-status={p.state === 'active' ? 'confirmed' : 'pending'}>
                    {p.state}
                  </span>
                  <span className="kv-muted">
                    {p.sell_channel === 'on_site_only' ? t('catalog.channel_on_site_only') : t('catalog.channel_online_and_on_site')}
                  </span>
                  {p.state === 'active' ? (
                    <button
                      type="button"
                      className="kv-link-button kv-danger"
                      onClick={() => void updatePackage(p.package_id, { state: 'inactive' }).then(() => load(business.business_id))}
                    >
                      {t('catalog.deactivate')}
                    </button>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ul>

        <form className="kv-panel kv-stack" onSubmit={submit}>
          <h2>{t('catalog.new_package')}</h2>
          <Field label={t('catalog.name')} name="package_name" value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <label className="kv-field">
            <span>{t('catalog.package_item_kind')}</span>
            <select className="kv-select" value={form.item_kind} onChange={(e) => setForm({ ...form, item_kind: e.target.value as 'service' | 'combo', item_id: '' })}>
              <option value="service">{t('catalog.item_kind_service')}</option>
              <option value="combo">{t('catalog.item_kind_combo')}</option>
            </select>
          </label>
          <label className="kv-field">
            <span>{t('catalog.package_item')}</span>
            <select className="kv-select" value={form.item_id} onChange={(e) => setForm({ ...form, item_id: e.target.value })}>
              <option value="">{t('business.onboarding.choose')}</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <div className="kv-row">
            <Field label={t('catalog.package_sessions')} name="sessions" type="number" min={2} max={50} value={form.sessions} onChange={(e) => setForm({ ...form, sessions: e.target.value })} />
            <Field label={t('catalog.package_validity_days')} name="validity_days" type="number" min={30} max={730} value={form.validity_days} onChange={(e) => setForm({ ...form, validity_days: e.target.value })} />
          </div>
          <Field label={t('catalog.price')} name="package_price" inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
          <label className="kv-field">
            <span>{t('catalog.package_scope')}</span>
            <select className="kv-select" value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value as 'purchase_branch' | 'all_branches' })}>
              <option value="all_branches">{t('catalog.package_scope_all')}</option>
              <option value="purchase_branch">{t('catalog.package_scope_branch')}</option>
            </select>
          </label>
          <label className="kv-field">
            <span>{t('public.refund_policy')}</span>
            <select className="kv-select" value={form.refund_rule} onChange={(e) => setForm({ ...form, refund_rule: e.target.value as 'none' | 'proportional_unused' | 'proportional_minus_fee' })}>
              <option value="proportional_unused">{t('public.refund_proportional')}</option>
              <option value="proportional_minus_fee">{t('catalog.refund_proportional_minus_fee')}</option>
              <option value="none">{t('public.refund_none')}</option>
            </select>
          </label>
          {form.refund_rule === 'proportional_minus_fee' ? (
            <Field label={t('catalog.refund_fee_label')} name="refund_fee" inputMode="decimal" value={form.refund_fee} onChange={(e) => setForm({ ...form, refund_fee: e.target.value })} />
          ) : null}
          <Button type="submit" disabled={!form.name.trim() || !form.item_id || !form.price.trim()}>
            {t('catalog.save')}
          </Button>
        </form>
      </div>
    </section>
  );
}

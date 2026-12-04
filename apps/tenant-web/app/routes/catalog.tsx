import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { listBusinesses } from '@koovela/sdk/business';
import {
  createService,
  createServiceGroup,
  deleteService,
  deleteServiceGroup,
  deleteServicePhoto,
  importCatalog,
  listServiceGroups,
  listServices,
  updateService,
  uploadServicePhoto,
  type ServiceGroup,
  type ServiceView,
} from '@koovela/sdk/catalog';
import { BranchPricing } from '../components/catalog/BranchPricing.tsx';
import { CatalogTabs } from '../components/catalog/CatalogTabs.tsx';
import { VersionHistory } from '../components/catalog/VersionHistory.tsx';
import { problemDetail, useCurrentBusiness, type BusinessSummary } from '../business.ts';

/**
 * P12 · Serviços e preços (Figma 12:923; spec 006 US1/US2, T017/T024):
 * grupos ordenados, CRUD com aviso de homônimo, preparo/limpeza, vigência futura opcional,
 * upload de até 5 fotos, preço próprio por unidade, histórico de versões e importação entre negócios.
 */
export const meta = () => [{ title: `${t('catalog.services_title')} · Koovela` }];

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

export default function CatalogServices() {
  const { business, branches } = useCurrentBusiness();
  const [businesses, setBusinesses] = useState<BusinessSummary[]>([]);
  const [groups, setGroups] = useState<ServiceGroup[]>([]);
  const [services, setServices] = useState<ServiceView[]>([]);
  const [editing, setEditing] = useState<ServiceView | null>(null);
  const [groupName, setGroupName] = useState('');
  const [importFromId, setImportFromId] = useState('');
  const [consent, setConsent] = useState(false);
  const [form, setForm] = useState({
    name: '',
    description: '',
    group_id: '',
    duration_min: '45',
    prep_min: '0',
    cleanup_min: '0',
    price_kind: 'fixed' as 'fixed' | 'from',
    price: '50,00',
    visibility: 'public' as 'public' | 'internal',
    valid_from: '',
  });
  const [notice, setNotice] = useState<string>();
  const [warning, setWarning] = useState<string>();
  const [error, setError] = useState<string>();

  const load = useCallback(async (businessId: string) => {
    const [gr, sr, bz] = await Promise.all([
      listServiceGroups({ business_id: businessId }).catch(() => undefined),
      listServices({ business_id: businessId }).catch(() => undefined),
      listBusinesses().catch(() => undefined),
    ]);
    if (gr?.status === 200 && Array.isArray(gr.data?.items)) setGroups(gr.data.items);
    if (sr?.status === 200 && Array.isArray(sr.data?.items)) setServices(sr.data.items);
    const bzItems = (bz?.data as unknown as { items?: BusinessSummary[] } | undefined)?.items;
    if (bz?.status === 200 && Array.isArray(bzItems)) setBusinesses(bzItems.filter((x) => x.business_id !== businessId));
  }, []);

  useEffect(() => {
    if (business) void load(business.business_id);
  }, [business, load]);

  if (!business) {
    return (
      <section className="kv-stack" data-screen-code="P12">
        <CatalogTabs />
        <p className="kv-muted">{t('business.loading')}</p>
      </section>
    );
  }

  function resetForm() {
    setEditing(null);
    setForm({
      name: '',
      description: '',
      group_id: '',
      duration_min: '45',
      prep_min: '0',
      cleanup_min: '0',
      price_kind: 'fixed',
      price: '50,00',
      visibility: 'public',
      valid_from: '',
    });
  }

  function startEdit(s: ServiceView) {
    setEditing(s);
    setForm({
      name: s.name,
      description: s.description,
      group_id: s.group_id ?? '',
      duration_min: String(s.current_version.duration_min),
      prep_min: String(s.current_version.prep_min),
      cleanup_min: String(s.current_version.cleanup_min),
      price_kind: s.current_version.price_kind,
      price: (Number(s.current_version.price.amount_cents) / 100).toFixed(2).replace('.', ','),
      visibility: s.visibility,
      valid_from: '',
    });
  }

  async function addGroup(e: React.FormEvent) {
    e.preventDefault();
    if (!groupName.trim()) return;
    setError(undefined);
    const r = await createServiceGroup({ business_id: business!.business_id, name: groupName.trim() });
    if (r.status !== 201) return setError(problemDetail(r.data, t('business.error')));
    setGroupName('');
    await load(business!.business_id);
  }

  async function submitService(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    setWarning(undefined);
    const cents = BigInt(Math.round(Number(form.price.replace(',', '.')) * 100));
    const payload = {
      business_id: business!.business_id,
      name: form.name.trim(),
      description: form.description.trim(),
      group_id: form.group_id || null,
      duration_min: Number(form.duration_min),
      prep_min: Number(form.prep_min),
      cleanup_min: Number(form.cleanup_min),
      price_kind: form.price_kind,
      price: { amount_cents: Number(cents), currency: 'BRL' as const },
      visibility: form.visibility,
      ...(editing && form.valid_from ? { valid_from: new Date(form.valid_from).toISOString() } : {}),
    };

    const r = editing
      ? await updateService(editing.service_id, payload as never)
      : await createService(payload as never);
    if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    const view = r.data as ServiceView;
    if (view.warnings?.includes('catalog.duplicate_service_name')) setWarning(t('catalog.duplicate_name_warning'));
    setNotice(`${view.name} · ${t('catalog.save')}`);
    resetForm();
    await load(business!.business_id);
  }

  async function removeOrArchive(s: ServiceView) {
    setError(undefined);
    if (s.used) {
      const r = await updateService(s.service_id, { state: 'archived' });
      if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    } else {
      const r = await deleteService(s.service_id);
      if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    }
    await load(business!.business_id);
  }

  async function onPhotoUpload(serviceId: string, file: File | undefined) {
    if (!file) return;
    setError(undefined);
    const r = await uploadServicePhoto(serviceId, { file, image_usage_declared: consent });
    if (r.status !== 201) return setError(problemDetail(r.data, t('business.error')));
    await load(business!.business_id);
  }

  return (
    <section className="kv-stack" data-screen-code="P12">
      <div className="kv-team-head">
        <div>
          <h1>{t('catalog.services_title')}</h1>
          <p className="kv-muted">{business.name}</p>
        </div>
        {editing ? (
          <Button type="button" variant="secondary" onClick={resetForm}>
            {t('catalog.new_service')}
          </Button>
        ) : null}
      </div>
      <CatalogTabs />
      {business.price_display === 'never' ? (
        <p className="kv-info" data-testid="health-price-notice">
          {t('catalog.health_internal_notice')}
        </p>
      ) : null}
      {warning ? <p className="kv-warning">{warning}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}

      <div className="kv-split">
        <div className="kv-stack">
          <section className="kv-panel kv-stack" aria-labelledby="groups-heading">
            <h2 id="groups-heading">{t('catalog.groups_title')}</h2>
            <form className="kv-row" onSubmit={addGroup}>
              <Field label={t('catalog.new_group')} name="group_name" value={groupName} onChange={(e) => setGroupName(e.target.value)} />
              <Button type="submit" variant="secondary" disabled={!groupName.trim()}>
                {t('catalog.save')}
              </Button>
            </form>
            <ul className="kv-plain kv-chips">
              {groups.map((g) => (
                <li key={g.group_id} className="kv-chip">
                  <span>{g.name}</span>
                  <button
                    type="button"
                    className="kv-link-button"
                    aria-label={`${t('catalog.delete')} ${g.name}`}
                    onClick={() => void deleteServiceGroup(g.group_id).then(() => load(business.business_id))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </section>

          {businesses.length > 0 ? (
            <section className="kv-panel kv-row">
              <select className="kv-select" aria-label={t('catalog.services_title')} value={importFromId} onChange={(e) => setImportFromId(e.target.value)}>
                <option value="">{t('business.onboarding.choose')}</option>
                {businesses.map((b) => (
                  <option key={b.business_id} value={b.business_id}>
                    {b.name}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="secondary"
                disabled={!importFromId}
                onClick={() =>
                  void importCatalog({ source_business_id: importFromId, target_business_id: business.business_id }).then(() => load(business.business_id))
                }
              >
                {t('catalog.import_catalog')}
              </Button>
            </section>
          ) : null}

          <ul className="kv-plain kv-stack" aria-label={t('catalog.services_title')}>
            {services.map((s) => (
              <li key={s.service_id} className="kv-panel kv-stack" data-testid="service-row">
                <div className="kv-device">
                  <div className="kv-cell-text">
                    <strong>{s.name}</strong>
                    <small>
                      {t('catalog.service_summary', {
                        duration: t('public.duration_min', { min: s.current_version.duration_min }),
                        price: s.current_version.price_kind === 'from'
                          ? t('public.price_from', { value: brl(s.current_version.price.amount_cents) })
                          : brl(s.current_version.price.amount_cents),
                        version: s.current_version.number,
                      })}
                    </small>
                  </div>
                  <div className="kv-row">
                    <span className="kv-badge" data-status={s.state === 'active' ? 'confirmed' : 'pending'}>
                      {s.state}
                    </span>
                    <Button type="button" variant="secondary" onClick={() => startEdit(s)}>
                      {t('catalog.edit')}
                    </Button>
                    <button type="button" className="kv-link-button kv-danger" onClick={() => void removeOrArchive(s)}>
                      {s.used ? t('catalog.archive') : t('catalog.delete')}
                    </button>
                  </div>
                </div>
                {s.photos.length > 0 ? (
                  <div className="kv-row">
                    {s.photos.map((p) => (
                      <div key={p.media_id} className="kv-row">
                        <img
                          src={((p.urls as { webp?: Record<string, string> }).webp?.['320'] ?? '')}
                          alt={s.name}
                          width={56}
                          height={56}
                          loading="lazy"
                        />
                        <button
                          type="button"
                          className="kv-link-button"
                          onClick={() => void deleteServicePhoto(s.service_id, p.media_id).then(() => load(business.business_id))}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
                {s.photos.length < 5 ? (
                  <div className="kv-row">
                    <label className="kv-check">
                      <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                      <span>{t('catalog.photo_consent')}</span>
                    </label>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      aria-label={`${t('catalog.photos')} · ${s.name}`}
                      onChange={(e) => void onPhotoUpload(s.service_id, e.target.files?.[0])}
                    />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>

        <div className="kv-stack">
          <form className="kv-panel kv-stack" onSubmit={submitService}>
            <h2>{editing ? editing.name : t('catalog.new_service')}</h2>
            <Field label={t('catalog.name')} name="name" value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <label className="kv-field">
              <span>{t('catalog.description')}</span>
              <textarea className="kv-textarea" rows={2} maxLength={1000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </label>
            <label className="kv-field">
              <span>{t('catalog.group')}</span>
              <select className="kv-select" value={form.group_id} onChange={(e) => setForm({ ...form, group_id: e.target.value })}>
                <option value="">—</option>
                {groups.map((g) => (
                  <option key={g.group_id} value={g.group_id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="kv-row">
              <Field label={t('catalog.duration')} name="duration_min" type="number" step={5} min={5} max={720} value={form.duration_min} onChange={(e) => setForm({ ...form, duration_min: e.target.value })} />
              <Field label={t('catalog.prep')} name="prep_min" type="number" step={5} min={0} max={120} value={form.prep_min} onChange={(e) => setForm({ ...form, prep_min: e.target.value })} />
              <Field label={t('catalog.cleanup')} name="cleanup_min" type="number" step={5} min={0} max={120} value={form.cleanup_min} onChange={(e) => setForm({ ...form, cleanup_min: e.target.value })} />
            </div>
            <label className="kv-field">
              <span>{t('catalog.price_kind')}</span>
              <select className="kv-select" value={form.price_kind} onChange={(e) => setForm({ ...form, price_kind: e.target.value as 'fixed' | 'from' })}>
                <option value="fixed">{t('catalog.price_fixed')}</option>
                <option value="from">{t('catalog.price_from')}</option>
              </select>
            </label>
            <Field label={t('catalog.price')} name="price" inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
            <label className="kv-field">
              <span>{t('catalog.visibility')}</span>
              <select className="kv-select" value={form.visibility} onChange={(e) => setForm({ ...form, visibility: e.target.value as 'public' | 'internal' })}>
                <option value="public">{t('catalog.visibility_public')}</option>
                <option value="internal">{t('catalog.visibility_internal')}</option>
              </select>
            </label>
            {editing ? (
              <Field label={t('catalog.valid_from')} name="valid_from" type="datetime-local" value={form.valid_from} onChange={(e) => setForm({ ...form, valid_from: e.target.value })} />
            ) : null}
            <Button type="submit" disabled={!form.name.trim()}>
              {t('catalog.save')}
            </Button>
          </form>

          {editing && branches.length > 1 ? (
            <BranchPricing serviceId={editing.service_id} items={editing.branches} branches={branches} onSaved={() => load(business.business_id)} />
          ) : null}
          {editing ? <VersionHistory serviceId={editing.service_id} /> : null}
        </div>
      </div>
    </section>
  );
}

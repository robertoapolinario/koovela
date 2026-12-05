import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { listServices, type ServiceView } from '@koovela/sdk/catalog';
import {
  archiveCommissionRule,
  getCommissionSettings,
  listCommissionRules,
  listProfessionals,
  setCommissionSettings,
  simulateCommission,
  upsertCommissionRule,
  type CommissionQuote,
  type CommissionRuleVersion,
  type CommissionSettingsVersion,
  type ProfessionalSummary,
} from '@koovela/sdk/workforce';
import { WorkforceTabs } from '../components/workforce/WorkforceTabs.tsx';
import { problemDetail, useCurrentBusiness } from '../business.ts';

/**
 * P16 · Comissões e regras (spec 007 US5, D17):
 * configuração da base de cálculo exclusiva do Proprietário, regras versionadas por nível
 * (negócio, profissional, serviço, profissional+serviço) e simulador com a mesma função pura.
 */
export const meta = () => [{ title: `${t('workforce.commission_title')} · Koovela` }];

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

const toCentsNum = (v: string) => {
  const n = BigInt(Math.round(Number(v.replace(',', '.') || '0') * 100));
  return Number(n > 0n ? n : 0n);
};

export default function CommissionPage() {
  const { business } = useCurrentBusiness();
  const [settings, setSettings] = useState<CommissionSettingsVersion>();
  const [base, setBase] = useState<'discounted' | 'full'>('discounted');
  const [deductFees, setDeductFees] = useState(false);
  const [rules, setRules] = useState<CommissionRuleVersion[]>([]);
  const [pros, setPros] = useState<ProfessionalSummary[]>([]);
  const [services, setServices] = useState<ServiceView[]>([]);
  const [level, setLevel] = useState<'business' | 'professional' | 'service' | 'professional_service'>('business');
  const [proId, setProId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [ratePct, setRatePct] = useState('40');
  const [floorBrl, setFloorBrl] = useState('');
  const [capBrl, setCapBrl] = useState('');
  const [simFull, setSimFull] = useState('100,00');
  const [simDiscount, setSimDiscount] = useState('20,00');
  const [simFees, setSimFees] = useState('5,00');
  const [simResult, setSimResult] = useState<CommissionQuote>();
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  const load = useCallback(async (businessId: string) => {
    const [st, rl, pr, sv] = await Promise.all([
      getCommissionSettings({ business_id: businessId }).catch(() => undefined),
      listCommissionRules({ business_id: businessId }).catch(() => undefined),
      listProfessionals({ business_id: businessId }).catch(() => undefined),
      listServices({ business_id: businessId }).catch(() => undefined),
    ]);
    if (st?.status === 200) {
      setSettings(st.data.current);
      setBase(st.data.current.base);
      setDeductFees(st.data.current.deduct_payment_fees);
    }
    if (rl?.status === 200 && Array.isArray(rl.data?.items)) setRules(rl.data.items);
    if (pr?.status === 200 && Array.isArray(pr.data?.items)) {
      setPros(pr.data.items);
      if (!proId && pr.data.items[0]) setProId(pr.data.items[0].professional_id);
    }
    if (sv?.status === 200 && Array.isArray(sv.data?.items)) {
      setServices(sv.data.items);
      if (!serviceId && sv.data.items[0]) setServiceId(sv.data.items[0].service_id);
    }
  }, [proId, serviceId]);

  useEffect(() => {
    if (business) void load(business.business_id);
  }, [business, load]);

  if (!business) {
    return (
      <section className="kv-stack" data-screen-code="P16">
        <WorkforceTabs />
        <p className="kv-muted">{t('business.loading')}</p>
      </section>
    );
  }
  const activeBiz = business;

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    setNotice(undefined);
    const r = await setCommissionSettings({ business_id: activeBiz.business_id, base, deduct_payment_fees: deductFees });
    if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    setNotice(t('workforce.settings_saved'));
    await load(activeBiz.business_id);
  }

  async function saveRule(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    setNotice(undefined);
    const r = await upsertCommissionRule({
      business_id: activeBiz.business_id,
      level,
      ...(level === 'professional' || level === 'professional_service' ? { professional_id: proId } : {}),
      ...(level === 'service' || level === 'professional_service' ? { service_id: serviceId } : {}),
      rate_bps: Math.round(Number(ratePct.replace(',', '.')) * 100),
      floor: floorBrl.trim() ? ({ amount_cents: toCentsNum(floorBrl), currency: 'BRL' } as never) : null,
      cap: capBrl.trim() ? ({ amount_cents: toCentsNum(capBrl), currency: 'BRL' } as never) : null,
    });
    if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    setNotice(t('workforce.rule_saved'));
    await load(activeBiz.business_id);
  }

  async function runSim(e: React.FormEvent) {
    e.preventDefault();
    if (!proId || !serviceId) return;
    setError(undefined);
    const r = await simulateCommission({
      professional_id: proId,
      service_id: serviceId,
      full_price: { amount_cents: toCentsNum(simFull), currency: 'BRL' } as never,
      discount: { amount_cents: toCentsNum(simDiscount), currency: 'BRL' } as never,
      payment_fees: { amount_cents: toCentsNum(simFees), currency: 'BRL' } as never,
    });
    if (r.status !== 200) return setError(problemDetail(r.data, t('business.error')));
    setSimResult(r.data);
  }

  return (
    <section className="kv-stack" data-screen-code="P16">
      <h1>{t('workforce.commission_title')}</h1>
      <WorkforceTabs />
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}

      <form className="kv-panel kv-stack" onSubmit={saveSettings} aria-label={t('workforce.settings_title')}>
        <h2>{t('workforce.settings_title')}</h2>
        {settings ? <p className="kv-muted">{`${t(`workforce.base_${settings.base}`)} · ${settings.valid_from}`}</p> : null}
        <label className="kv-field">
          <span>{t('workforce.base_label')}</span>
          <select className="kv-select" value={base} onChange={(e) => setBase(e.target.value as 'discounted' | 'full')}>
            <option value="discounted">{t('workforce.base_discounted')}</option>
            <option value="full">{t('workforce.base_full')}</option>
          </select>
        </label>
        <label className="kv-row">
          <input type="checkbox" checked={deductFees} onChange={(e) => setDeductFees(e.target.checked)} />
          <span>{t('workforce.deduct_fees')}</span>
        </label>
        <Button type="submit">{t('workforce.save_settings')}</Button>
      </form>

      <form className="kv-panel kv-stack" onSubmit={saveRule} aria-label={t('workforce.rules_title')}>
        <h2>{t('workforce.rules_title')}</h2>
        <div className="kv-row">
          <label className="kv-field">
            <span>{t('workforce.rule_level')}</span>
            <select className="kv-select" value={level} onChange={(e) => setLevel(e.target.value as typeof level)}>
              <option value="business">{t('workforce.level_business')}</option>
              <option value="professional">{t('workforce.level_professional')}</option>
              <option value="service">{t('workforce.level_service')}</option>
              <option value="professional_service">{t('workforce.level_professional_service')}</option>
            </select>
          </label>
          {level === 'professional' || level === 'professional_service' ? (
            <label className="kv-field">
              <span>{t('staff.team.col_member')}</span>
              <select className="kv-select" value={proId} onChange={(e) => setProId(e.target.value)}>
                {pros.map((p) => (
                  <option key={p.professional_id} value={p.professional_id}>
                    {p.display_name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {level === 'service' || level === 'professional_service' ? (
            <label className="kv-field">
              <span>{t('catalog.item_kind_service')}</span>
              <select className="kv-select" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
                {services.map((s) => (
                  <option key={s.service_id} value={s.service_id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
        <div className="kv-row">
          <Field label={t('workforce.rate_percent')} name="rate_pct" inputMode="decimal" value={ratePct} onChange={(e) => setRatePct(e.target.value)} />
          <Field label={t('workforce.floor_brl')} name="floor_brl" inputMode="decimal" value={floorBrl} onChange={(e) => setFloorBrl(e.target.value)} />
          <Field label={t('workforce.cap_brl')} name="cap_brl" inputMode="decimal" value={capBrl} onChange={(e) => setCapBrl(e.target.value)} />
        </div>
        <Button type="submit">{t('workforce.save_rule')}</Button>
      </form>

      <ul className="kv-plain kv-stack">
        {rules.map((r) => (
          <li key={r.version_id} className="kv-device" data-testid="rule-row">
            <div>
              <strong>{r.level} · {(r.rate_bps / 100).toFixed(2)}%</strong>
              <p className="kv-muted">{r.valid_from}</p>
            </div>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void archiveCommissionRule(r.rule_id).then(() => load(business.business_id))}
            >
              {t('catalog.archive')}
            </Button>
          </li>
        ))}
      </ul>

      <form className="kv-panel kv-stack" onSubmit={runSim} aria-label={t('workforce.simulate_title')}>
        <h2>{t('workforce.simulate_title')}</h2>
        <div className="kv-row">
          <Field label={t('workforce.sim_full_price')} name="sim_full" inputMode="decimal" value={simFull} onChange={(e) => setSimFull(e.target.value)} />
          <Field label={t('workforce.sim_discount')} name="sim_discount" inputMode="decimal" value={simDiscount} onChange={(e) => setSimDiscount(e.target.value)} />
          <Field label={t('workforce.sim_fees')} name="sim_fees" inputMode="decimal" value={simFees} onChange={(e) => setSimFees(e.target.value)} />
        </div>
        <Button type="submit" variant="secondary" disabled={!proId || !serviceId}>
          {t('workforce.simulate_btn')}
        </Button>
        {simResult ? (
          <p role="status" data-testid="sim-result">
            {t('workforce.sim_result', {
              commission: brl(simResult.commission.amount_cents),
              owner_share: brl(simResult.owner_share.amount_cents),
              base: brl(simResult.base.amount_cents),
              level: simResult.applied_level,
            })}
          </p>
        ) : null}
      </form>
    </section>
  );
}

import { useEffect, useState } from 'react';
import { Outlet, useNavigate } from 'react-router';
import { setOnUnauthorized } from '@koovela/sdk';
import { getCurrentTerms } from '@koovela/sdk/business';
import { t } from '@koovela/i18n';
import { ApiStatus, SidebarLayout, navItems } from '@koovela/ui-web';
import { SupportBanner } from '../components/SupportBanner.tsx';
import { useCurrentBusiness, type BranchSummary } from '../business.ts';

const items = navItems('tenant-web', { homeKey: 'home' });

function BranchSelector({ branches }: { readonly branches: readonly BranchSummary[] }) {
  const visible = branches.filter((b) => b.state !== 'closed');
  const options = visible.length > 0 ? visible : branches;
  const [selected, setSelected] = useState('');
  const current = options.some((b) => b.branch_id === selected) ? selected : (options[0]?.branch_id ?? '');
  return (
    <label>
      <span className="kv-visually-hidden">{t('shell.branch_selector')} </span>
      <select className="kv-select" aria-label={t('shell.branch_selector')} value={current} onChange={(e) => setSelected(e.target.value)} disabled={options.length === 0}>
        {options.length === 0 ? <option value="">{t('shell.branch_none')}</option> : options.map((b) => <option key={b.branch_id} value={b.branch_id}>{b.name}</option>)}
      </select>
    </label>
  );
}

export default function TenantLayout() {
  const navigate = useNavigate();
  const { branches } = useCurrentBusiness();
  if (typeof window !== 'undefined') setOnUnauthorized(() => void navigate('/entrar', { replace: true }));
  // Versão nova dos termos em vigor sem aceite: o painel inteiro leva ao aceite (spec 005, T063/T065).
  useEffect(() => {
    setOnUnauthorized(() => void navigate('/entrar', { replace: true }));
    void getCurrentTerms()
      .then((r) => {
        if (r.status === 200 && (r.data as unknown as { items: { accepted: boolean }[] }).items.some((i) => !i.accepted)) void navigate('/terms', { replace: true });
      })
      .catch(() => undefined);
    return () => setOnUnauthorized(undefined);
  }, [navigate]);
  return (
    <SidebarLayout brand={t('shell.tenant_brand')} navLabel={t('shell.nav_label')} items={items} header={<BranchSelector branches={branches} />} footer={<ApiStatus />}>
      <SupportBanner />
      <Outlet />
    </SidebarLayout>
  );
}

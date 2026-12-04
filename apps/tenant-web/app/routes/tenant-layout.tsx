import { useEffect } from 'react';
import { Outlet, useNavigate } from 'react-router';
import { setOnUnauthorized } from '@koovela/sdk';
import { getCurrentTerms } from '@koovela/sdk/business';
import { t } from '@koovela/i18n';
import { ApiStatus, SidebarLayout, navItems } from '@koovela/ui-web';
import { SupportBanner } from '../components/SupportBanner.tsx';

const items = navItems('tenant-web', { homeKey: 'home' });

function BranchSelector() {
  return (
    <label>
      <span className="kv-visually-hidden">{t('shell.branch_selector')} </span>
      <select className="kv-select" aria-label={t('shell.branch_selector')} defaultValue="centro">
        <option value="centro">{t('shell.branch_example')}</option>
      </select>
    </label>
  );
}

export default function TenantLayout() {
  const navigate = useNavigate();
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
    <SidebarLayout brand={t('shell.tenant_brand')} navLabel={t('shell.nav_label')} items={items} header={<BranchSelector />} footer={<ApiStatus />}>
      <SupportBanner />
      <Outlet />
    </SidebarLayout>
  );
}

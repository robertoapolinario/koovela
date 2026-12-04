import { useEffect, useState } from 'react';
import { Outlet, useNavigate } from 'react-router';
import { t } from '@koovela/i18n';
import { setOnUnauthorized } from '@koovela/sdk';
import { getPlatformAdminMe } from '@koovela/sdk/identity';
import { ApiStatus, SidebarLayout, navItems, type NavItem } from '@koovela/ui-web';
import { menuFor, type AdminProfile } from '../menu.ts';

const base = navItems('admin-web', { homeKey: 'overview' });
// Contas da Gestão (spec 003, T067): só o SRE vê (filtro pela matriz em menu.ts).
const accounts: NavItem = { key: 'accounts', label: t('admin.accounts.nav'), screen: 'G-contas', path: '/contas' };
const catalogSuggestions: NavItem = { key: 'catalog_suggestions', label: t('catalog.admin_suggestions_title'), screen: 'G-catalog-suggestions', path: '/catalog-suggestions' };

/** admin.koovela.com → bi.koovela.com (e admin-stg. → bi-stg. no staging). */
const biHost = (external: string) =>
  typeof window === 'undefined' ? external : window.location.hostname.replace(/^admin(?=[.-])/, 'bi');

export default function AdminLayout() {
  const [profile, setProfile] = useState<AdminProfile>();
  const navigate = useNavigate();
  if (typeof window !== 'undefined') setOnUnauthorized(() => void navigate('/entrar', { replace: true }));
  useEffect(() => {
    setOnUnauthorized(() => void navigate('/entrar', { replace: true }));
    void getPlatformAdminMe()
      .then((r) => (r.status === 200 ? setProfile(r.data.profile) : undefined))
      .catch(() => undefined);
    return () => setOnUnauthorized(undefined);
  }, [navigate]);
  const items = menuFor([...base, accounts, catalogSuggestions], profile);
  return (
    <SidebarLayout brand={t('shell.admin_brand')} navLabel={t('shell.nav_label')} items={items} theme="dark" hostFor={biHost} footer={<ApiStatus />}>
      <Outlet />
    </SidebarLayout>
  );
}

import { useEffect, useState } from 'react';
import { Outlet, useNavigate } from 'react-router';
import { t } from '@koovela/i18n';
import { setOnUnauthorized } from '@koovela/sdk';
import { getPlatformAdminMe } from '@koovela/sdk/identity';
import { ApiStatus, SidebarLayout, navItems, type NavItem, type ShellUser } from '@koovela/ui-web';
import { menuFor, type AdminProfile } from '../menu.ts';

const base = navItems('admin-web', { homeKey: 'overview' });
// Contas da Gestão (spec 003, T067): só o SRE vê (filtro pela matriz em menu.ts).
const accounts: NavItem = { key: 'accounts', label: t('admin.accounts.nav'), screen: 'G-contas', path: '/contas', icon: 'lock', section: t('nav.section.engineering') };
const catalogSuggestions: NavItem = {
  key: 'catalog_suggestions',
  label: t('catalog.admin_suggestions_title'),
  screen: 'G-catalog-suggestions',
  path: '/catalog-suggestions',
  icon: 'list',
  section: t('nav.section.platform'),
};

/** Insere o item logo depois do último da mesma seção, para a seção não se partir na barra lateral. */
function withinSection(items: readonly NavItem[], extra: NavItem): NavItem[] {
  const at = items.map((i) => i.section).lastIndexOf(extra.section);
  return at < 0 ? [...items, extra] : [...items.slice(0, at + 1), extra, ...items.slice(at + 1)];
}

/** Ambiente pelo endereço (admin-dev., localhost e .localhost são desenvolvimento; D54). */
function environment(): string {
  if (typeof window === 'undefined') return t('shell.environment_production');
  const host = window.location.hostname;
  return /(^|[.-])dev[.-]|localhost$|^127\./.test(host) ? t('shell.environment_development') : t('shell.environment_production');
}

interface AdminMe {
  readonly display_name: string;
  readonly profile: AdminProfile;
  readonly support_level: 'n1' | 'n2' | null;
  readonly mfa_enrolled: boolean;
}

/** "Suporte N2 · MFA ativo" (Figma 4:402). */
function userOf(me: AdminMe | undefined): ShellUser | undefined {
  if (!me) return undefined;
  const role = [t(`admin.profiles.${me.profile}`), me.support_level?.toUpperCase()].filter(Boolean).join(' ');
  return { name: me.display_name, detail: `${role} · ${t(me.mfa_enrolled ? 'shell.admin_mfa_on' : 'shell.admin_mfa_off')}` };
}

/** admin.koovela.com → bi.koovela.com (e admin-dev. → bi-dev. no dev). */
const biHost = (external: string) =>
  typeof window === 'undefined' ? external : window.location.hostname.replace(/^admin(?=[.-])/, 'bi');

export default function AdminLayout() {
  const [me, setMe] = useState<AdminMe>();
  const profile = me?.profile;
  const navigate = useNavigate();
  if (typeof window !== 'undefined') setOnUnauthorized(() => void navigate('/entrar', { replace: true }));
  useEffect(() => {
    setOnUnauthorized(() => void navigate('/entrar', { replace: true }));
    void getPlatformAdminMe()
      .then((r) => (r.status === 200 ? setMe(r.data as AdminMe) : undefined))
      .catch(() => undefined);
    return () => setOnUnauthorized(undefined);
  }, [navigate]);
  const items = menuFor(withinSection(withinSection(base, catalogSuggestions), accounts), profile);
  return (
    <SidebarLayout
      brand={t('shell.admin_brand')}
      navLabel={t('shell.nav_label')}
      items={items}
      theme="dark"
      hostFor={biHost}
      context={
        <>
          <p className="kv-sidebar-context-title">{t('shell.admin_brand')}</p>
          <p className="kv-sidebar-context-sub">{t('shell.environment', { name: environment() })}</p>
        </>
      }
      user={userOf(me)}
      footer={<ApiStatus />}
    >
      <Outlet />
    </SidebarLayout>
  );
}

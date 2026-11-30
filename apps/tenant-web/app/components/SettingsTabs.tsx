import { NavLink } from 'react-router';
import { t } from '@koovela/i18n';

/** Abas de Configurações (Figma 13:2682, 15:3078, 15:3294): Funcionamento, Filiais, Link e QR, Cadastro. */
const TABS = [
  ['/settings/hours', 'business.settings.tab_hours'],
  ['/settings/branches', 'business.settings.tab_branches'],
  ['/settings', 'business.settings.tab_link'],
  ['/settings/client-profile', 'business.settings.tab_profile'],
] as const;

export function SettingsTabs() {
  return (
    <nav className="kv-tabs" aria-label={t('business.settings.tabs')}>
      {TABS.map(([to, key]) => (
        <NavLink key={to} to={to} end className={({ isActive }) => (isActive ? 'kv-tab kv-tab-active' : 'kv-tab')}>
          {t(key)}
        </NavLink>
      ))}
    </nav>
  );
}

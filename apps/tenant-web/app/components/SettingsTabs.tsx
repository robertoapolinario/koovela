import { NavLink } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';

/** Abas de Configurações (Figma 13:2682, 15:3078, 15:3294, 214:11453): Funcionamento, Filiais, Link e QR, Cadastro, Política (P19) e Anotações (P26). */
const TABS = [
  ['/settings/hours', 'business.settings.tab_hours'],
  ['/settings/branches', 'business.settings.tab_branches'],
  ['/settings', 'business.settings.tab_link'],
  ['/settings/client-profile', 'business.settings.tab_profile'],
  ['/settings/policy', 'business.settings.tab_policy'],
  ['/settings/disputes', 'business.settings.tab_disputes'],
] as const;

export function SettingsTabs() {
  const careOn = useFlag('engagement.care_notes');
  return (
    <nav className="kv-tabs" aria-label={t('business.settings.tabs')}>
      {TABS.map(([to, key]) => (
        <NavLink key={to} to={to} end className={({ isActive }) => (isActive ? 'kv-tab kv-tab-active' : 'kv-tab')}>
          {t(key)}
        </NavLink>
      ))}
      {careOn ? (
        <NavLink to="/settings/care-notes" end className={({ isActive }) => (isActive ? 'kv-tab kv-tab-active' : 'kv-tab')}>
          {t('care.tab_title')}
        </NavLink>
      ) : null}
    </nav>
  );
}

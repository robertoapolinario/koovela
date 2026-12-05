import { NavLink } from 'react-router';
import { t } from '@koovela/i18n';

const TABS = [
  ['/team', 'workforce.tab_team'],
  ['/team/schedules', 'workforce.tab_schedules'],
  ['/team/commission', 'workforce.tab_commission'],
] as const;

export function WorkforceTabs() {
  return (
    <nav className="kv-tabs" aria-label={t('nav.tenant.team')}>
      {TABS.map(([to, key]) => (
        <NavLink key={to} to={to} end className={({ isActive }) => (isActive ? 'kv-tab kv-tab-active' : 'kv-tab')}>
          {t(key)}
        </NavLink>
      ))}
    </nav>
  );
}

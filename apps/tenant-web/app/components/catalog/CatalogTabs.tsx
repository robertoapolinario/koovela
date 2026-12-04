import { NavLink } from 'react-router';
import { t } from '@koovela/i18n';

const TABS = [
  ['/catalog', 'catalog.services_title'],
  ['/catalog/combos', 'catalog.combos_title'],
  ['/catalog/packages', 'catalog.packages_title'],
] as const;

export function CatalogTabs() {
  return (
    <nav className="kv-tabs" aria-label={t('nav.tenant.catalog')}>
      {TABS.map(([to, key]) => (
        <NavLink key={to} to={to} end className={({ isActive }) => (isActive ? 'kv-tab kv-tab-active' : 'kv-tab')}>
          {t(key)}
        </NavLink>
      ))}
    </nav>
  );
}

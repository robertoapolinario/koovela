import { can, matrix, type AuthzContext } from '@koovela/platform-authz/matrix';
import type { NavItem } from '@koovela/ui-web';

/**
 * Menu do back-office filtrado pelo perfil, pela matriz (spec 003, T067; REQ-IDN-050/055): cada tela
 * com ação na matriz só aparece para os perfis que a podem executar. Telas cujas ações ainda não
 * existem na matriz (chegam com as próprias specs) aparecem para todos os perfis da Gestão.
 */
export const SCREEN_ACTION: Readonly<Record<string, string>> = {
  G02: 'slug.change_by_support',
  G03: 'ops.tenancy.list',
  G05: 'support_session.open',
  G07: 'billing.network_revenue.view',
  G08: 'payment.refund',
  G09: 'feature_flag.read',
  G10: 'audit.search',
  G27: 'platform_admin.list',
  G25: 'admin.catalog.suggestions.manage',
  G20: 'ops.notification.templates.update',
  G26: 'payments.fee_config.update',
  G28: 'payments.reconciliation.read',
  G29: 'scheduling.idle_limits.update',
  G30: 'admin.review.queue',
};

export type AdminProfile = 'support' | 'finance_ops' | 'growth' | 'sre';

export function menuFor(items: readonly NavItem[], profile: AdminProfile | undefined): NavItem[] {
  if (!profile) return [...items];
  const ctx: AuthzContext = { subject_id: 'me', roles: [{ role: profile }] };
  return items.filter((i) => {
    const action = SCREEN_ACTION[i.screen];
    return !action || can(matrix, ctx, action) === 'allow';
  });
}

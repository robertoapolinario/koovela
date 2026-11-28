import { can, type AuthzContext, type Resource } from '../can.ts';
import { matrix } from '../generated/matrix.ts';
import { PLATFORM_ROLES, type Role } from '../matrix.ts';

/**
 * Contexto canônico dos testes por célula (gerados): tenant T, filial B, um único papel. "Fora do
 * escopo" = outra filial (papéis com filiais) ou dado de outra pessoa (próprio).
 */
const T = '0190f0a1-0000-7000-8000-00000000000a';
const B = '0190f0a1-0000-7000-8000-0000000000b1';
const B2 = '0190f0a1-0000-7000-8000-0000000000b2';
const ME = '0190f0a1-0000-7000-8000-0000000000c1';
const OTHER = '0190f0a1-0000-7000-8000-0000000000c2';
const BRANCH_ROLES: readonly Role[] = ['manager', 'receptionist'];

export function decide(action: string, o: { role: string; granted: boolean; support: boolean; inScope: boolean }): 'allow' | 'forbidden' | 'not_found' {
  const role = o.role as Role;
  const platform = PLATFORM_ROLES.includes(role);
  const branchScoped = BRANCH_ROLES.includes(role);
  const grants = matrix.grantable ?? [];
  const ctx: AuthzContext = {
    subject_id: ME,
    tenant_id: role === 'consumer' ? undefined : T,
    support_session: o.support,
    roles: [{ role, ...(platform || role === 'consumer' ? {} : { tenant_id: T }), branch_scope: branchScoped ? [B, B2] : null, grants: o.granted ? grants : [] }],
  };
  const rule = matrix.actions[action];
  const tenantData = rule && ['branch', 'network', 'self'].includes(rule.scope) && role !== 'consumer' && !(platform && rule.scope === 'self');
  // Fora do escopo: papel com filiais → filial fora da lista (ainda visível? não: vira 404, normalizado a forbidden);
  // demais → dado de outra pessoa.
  const res: Resource = {
    ...(tenantData ? { tenant_id: T, branch_id: o.inScope || !branchScoped || rule?.scope === 'self' ? B : '0190f0a1-0000-7000-8000-0000000000b9' } : {}),
    owner_id: o.inScope ? ME : OTHER,
  };
  const d = can(matrix, ctx, action, res);
  return d === 'not_found' ? 'forbidden' : d;
}

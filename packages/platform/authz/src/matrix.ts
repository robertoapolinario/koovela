/** Tipos da matriz de permissões (packages/contracts/rbac/permissions.schema.json). */
export const ROLES = ['consumer', 'professional', 'receptionist', 'manager', 'owner', 'support', 'finance_ops', 'growth', 'sre'] as const;
export type Role = (typeof ROLES)[number];
export type TenantRole = 'professional' | 'receptionist' | 'manager' | 'owner';
export type PlatformRole = 'support' | 'finance_ops' | 'growth' | 'sre';
export const TENANT_ROLES: readonly Role[] = ['professional', 'receptionist', 'manager', 'owner'];
export const PLATFORM_ROLES: readonly Role[] = ['support', 'finance_ops', 'growth', 'sre'];

export type Scope = 'public' | 'internal' | 'self' | 'branch' | 'network' | 'platform';
export type Cell = 'allow' | 'deny' | 'allow_scoped' | 'allow_in_support_session' | { readonly allow_if_granted: string };

export interface ActionRule {
  readonly description?: string;
  readonly spec?: string;
  readonly scope: Scope;
  readonly sensitive?: boolean;
  readonly audit?: boolean;
  readonly pending?: string;
  readonly cells: Partial<Record<Role, Cell>>;
}

export interface Matrix {
  readonly version: number;
  readonly roles: readonly Role[];
  readonly grantable?: readonly string[];
  readonly actions: Readonly<Record<string, ActionRule>>;
}

import { describe, expect, it } from 'vitest';
import { can, type AuthzContext } from './can.ts';
import type { Matrix } from './matrix.ts';

// T039 — can(): allow_scoped por filial, allow_if_granted, papéis somados, 404 × 403 (REQ-IDN-052/056).
const T = '0190f0a1-0000-7000-8000-00000000000a';
const T2 = '0190f0a1-0000-7000-8000-00000000000b';
const B1 = '0190f0a1-0000-7000-8000-0000000000b1';
const B2 = '0190f0a1-0000-7000-8000-0000000000b2';
const ME = '0190f0a1-0000-7000-8000-0000000000c1';

const m: Matrix = {
  version: 1,
  roles: ['consumer', 'professional', 'receptionist', 'manager', 'owner', 'support', 'finance_ops', 'growth', 'sre'],
  grantable: ['manager.billing.view'],
  actions: {
    'schedule.others.view': { scope: 'branch', cells: { receptionist: 'allow_scoped', manager: 'allow_scoped', owner: 'allow', support: 'allow_in_support_session' } },
    'billing.branch_revenue.view': { scope: 'branch', cells: { manager: { allow_if_granted: 'manager.billing.view' }, owner: 'allow', finance_ops: 'allow' } },
    'commission.view': { scope: 'branch', cells: { professional: 'allow_scoped', manager: 'allow_scoped' } },
    'care_note.read': { scope: 'self', cells: { professional: 'allow_scoped', owner: 'allow', support: 'deny' } },
    'team.invite': { scope: 'network', cells: { owner: 'allow' } },
    'public.otp.request': { scope: 'public', cells: {} },
    'internal.x': { scope: 'internal', cells: {} },
  },
};
const staff = (roles: AuthzContext['roles'], extra: Partial<AuthzContext> = {}): AuthzContext => ({ subject_id: ME, tenant_id: T, roles, ...extra });

describe('can()', () => {
  it('allow_scoped respeita as filiais do vínculo (data-model.md tenant_membership.branch_scope)', () => {
    const recep = staff([{ role: 'receptionist', tenant_id: T, branch_scope: [B1] }]);
    expect(can(m, recep, 'schedule.others.view', { tenant_id: T, branch_id: B1 })).toBe('allow');
    // Filial fora do escopo: o recurso não é visível → 404.
    expect(can(m, recep, 'schedule.others.view', { tenant_id: T, branch_id: B2 })).toBe('not_found');
  });

  it('allow_if_granted respeita tenant_membership.grants e a filial', () => {
    const without = staff([{ role: 'manager', tenant_id: T, branch_scope: [B1], grants: [] }]);
    const withGrant = staff([{ role: 'manager', tenant_id: T, branch_scope: [B1], grants: ['manager.billing.view'] }]);
    expect(can(m, without, 'billing.branch_revenue.view', { tenant_id: T, branch_id: B1 })).toBe('forbidden');
    expect(can(m, withGrant, 'billing.branch_revenue.view', { tenant_id: T, branch_id: B1 })).toBe('allow');
    expect(can(m, withGrant, 'billing.branch_revenue.view', { tenant_id: T, branch_id: B2 })).toBe('not_found');
  });

  it('papéis se somam: Colaborador + Gerente vê comissão da filial e a própria', () => {
    const both = staff([
      { role: 'professional', tenant_id: T, branch_scope: null },
      { role: 'manager', tenant_id: T, branch_scope: [B1] },
    ]);
    expect(can(m, both, 'commission.view', { tenant_id: T, branch_id: B1, owner_id: 'outro' })).toBe('allow');
    expect(can(m, staff([{ role: 'professional', tenant_id: T }]), 'commission.view', { tenant_id: T, branch_id: B1, owner_id: 'outro' })).toBe('forbidden');
    expect(can(m, staff([{ role: 'professional', tenant_id: T }]), 'commission.view', { tenant_id: T, branch_id: B1, owner_id: ME })).toBe('allow');
  });

  it('recurso de outro tenant → 404; ação sem permissão sobre recurso visível → 403', () => {
    const owner = staff([{ role: 'owner', tenant_id: T }]);
    expect(can(m, owner, 'team.invite', { tenant_id: T2 })).toBe('not_found');
    expect(can(m, staff([{ role: 'manager', tenant_id: T, branch_scope: [B1] }]), 'team.invite', { tenant_id: T })).toBe('forbidden');
    expect(can(m, owner, 'team.invite', { tenant_id: T })).toBe('allow');
  });

  it('Gestão sem sessão de suporte não alcança dado de tenant; com sessão, só o liberado (REQ-IDN-055/063)', () => {
    const sup = (session: boolean) => ({ subject_id: ME, tenant_id: T, support_session: session, roles: [{ role: 'support' as const }] });
    expect(can(m, sup(false), 'schedule.others.view', { tenant_id: T, branch_id: B1 })).toBe('not_found');
    expect(can(m, sup(true), 'schedule.others.view', { tenant_id: T, branch_id: B1 })).toBe('allow');
    expect(can(m, sup(true), 'care_note.read', { tenant_id: T, owner_id: 'x' })).toBe('forbidden');
  });

  it('público para todos (até anônimo); interno nunca; ação fora da matriz negada', () => {
    expect(can(m, undefined, 'public.otp.request')).toBe('allow');
    expect(can(m, staff([{ role: 'owner', tenant_id: T }]), 'internal.x')).toBe('forbidden');
    expect(can(m, staff([{ role: 'owner', tenant_id: T }]), 'nao.existe')).toBe('forbidden');
    expect(can(m, undefined, 'team.invite', { tenant_id: T })).toBe('forbidden');
  });
});

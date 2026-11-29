import { describe, expect, it } from 'vitest';
import { TENANT_STATES, type TenantState } from '../db.ts';
import { ALLOWED_TRANSITIONS, canTransition, eventTypeFor } from './state-machine.ts';

// T021 — tabela de transições de data-model.md §3 (REQ-TEN-011). O teste de propriedade com
// banco (fast-check, T059) vem na US5.
const PERMITIDAS = [
  'provisioning→active',
  'provisioning→provisioning_failed',
  'provisioning_failed→provisioning',
  'active→migration_pending',
  'migration_pending→active',
  'active→suspended',
  'migration_pending→suspended',
  'suspended→active',
  'suspended→archived',
  'archived→suspended',
];

describe('máquina de estados do tenant', () => {
  it('permite exatamente as transições do data-model §3', () => {
    const all = TENANT_STATES.flatMap((f) => TENANT_STATES.map((t) => [f, t] as [TenantState, TenantState]));
    expect(all.filter(([f, t]) => canTransition(f, t)).map(([f, t]) => `${f}→${t}`).sort()).toEqual([...PERMITIDAS].sort());
  });

  it.each([
    ['archived', 'active'],
    ['provisioning', 'suspended'],
    ['provisioning_failed', 'active'],
    ['suspended', 'migration_pending'],
  ] as [TenantState, TenantState][])('recusa %s → %s', (f, t) => {
    expect(canTransition(f, t)).toBe(false);
  });

  it('todo estado tem entrada na tabela', () => {
    expect(Object.keys(ALLOWED_TRANSITIONS).sort()).toEqual([...TENANT_STATES].sort());
  });

  it('cada transição publica um evento do contrato', () => {
    expect(eventTypeFor(null, 'provisioning')).toBe('tenancy.tenant.provisioning_requested.v1');
    expect(eventTypeFor('provisioning', 'active')).toBe('tenancy.tenant.provisioned.v1');
    expect(eventTypeFor('provisioning', 'provisioning_failed')).toBe('tenancy.tenant.provisioning_failed.v1');
    expect(eventTypeFor('active', 'migration_pending')).toBe('tenancy.tenant.migration_failed.v1');
    expect(eventTypeFor('active', 'suspended')).toBe('tenancy.tenant.suspended.v1');
    expect(eventTypeFor('suspended', 'active')).toBe('tenancy.tenant.reactivated.v1');
    expect(eventTypeFor('suspended', 'archived')).toBe('tenancy.tenant.archived.v1');
    expect(eventTypeFor('archived', 'suspended')).toBe('tenancy.tenant.suspended.v1');
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { can, matrix } from '@koovela/platform-authz';
import { newId } from '@koovela/platform-outbox';
import { createStaff, PASSWORD, staffDeps, totpAt } from '../__tests__/staff-fixtures.ts';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { confirmTotpEnrollment, login, startTotpEnrollment, switchTenant } from '../staff/auth.ts';
import { grantTenantOwner } from '../team/tenant-owner.ts';
import { authzContextOf } from './context.ts';

// T096 — conta de equipe sem tenant ativo: só o papel `staff_no_tenant` (sessões e troca de tenant);
// nada de tenant; depois do vínculo direto, a troca para o tenant novo funciona (REQ-IDN-083/084).
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

describe('sessão de equipe sem tenant', () => {
  it('entra sem tenant, só alcança sessões e troca de tenant, e passa ao tenant novo depois do vínculo', async () => {
    const s = await createStaff(env);
    const now = new Date();
    const deps = staffDeps(env, () => now);
    const r = await login(deps, { email: s.email, password: PASSWORD, surface: 'tenant_web' });
    const { secret } = await startTotpEnrollment(deps, r.mfa_challenge_id);
    const session = await confirmTotpEnrollment(deps, r.mfa_challenge_id, await totpAt(secret, now));
    expect(session.tenants).toEqual([]);
    expect(session.active_tenant_id ?? null).toBeNull();

    const actor = { kind: 'staff' as const, subject_id: s.account, session_id: session.session_id, auth_time: 0 };
    const ctx = await authzContextOf(env.db, actor);
    expect(ctx.roles).toEqual([{ role: 'staff_no_tenant' }]);
    expect(can(matrix, ctx, 'session.switch_tenant')).toBe('allow');
    expect(can(matrix, ctx, 'self.sessions.list')).toBe('allow');
    for (const action of ['team.view', 'team.invite', 'support_session.list_tenant', 'appointment.create']) {
      if (matrix.actions[action]) expect(can(matrix, ctx, action, { tenant_id: newId() })).not.toBe('allow');
    }

    const tenant = newId();
    await expect(switchTenant(deps, { sessionId: session.session_id, accountId: s.account, tenantId: tenant })).rejects.toMatchObject({ status: 404 });
    await grantTenantOwner({ db: env.db }, { tenantId: tenant, accountId: s.account, roles: ['owner', 'professional'] });
    const moved = await switchTenant(deps, { sessionId: session.session_id, accountId: s.account, tenantId: tenant });
    expect(moved.active_tenant_id).toBe(tenant);
    const ctx2 = await authzContextOf(env.db, { ...actor, session_id: moved.session_id, tenant_id: tenant });
    expect(ctx2.roles.map((g) => g.role).sort()).toEqual(['owner', 'professional']);
  });
});

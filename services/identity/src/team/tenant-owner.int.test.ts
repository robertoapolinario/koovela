import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readAuditOutbox } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { addMember, createStaff } from '../__tests__/staff-fixtures.ts';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { SYSTEM_ACTOR } from '../audit.ts';
import { grantTenantOwner } from './tenant-owner.ts';

// T097 — Proprietário direto pelo onboarding (REQ-IDN-084): idempotente, só tenant sem Proprietário,
// conta de equipe ativa, auditado e com `identity.staff.joined.v1`.
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const audit = () => ({ actorId: SYSTEM_ACTOR, profile: 'system' as const, ip: '10.0.0.5', requestId: newId(), correlationId: newId() });

describe('Proprietário direto', () => {
  it('cria owner e professional, repetir não duplica, e registra na trilha', async () => {
    const s = await createStaff(env);
    const tenant = newId();
    const dropped: string[] = [];
    const deps = { db: env.db, dropCache: async (k: string[]) => void dropped.push(...k) };
    expect(await grantTenantOwner(deps, { tenantId: tenant, accountId: s.account, roles: ['owner', 'professional'] }, { ...audit(), tenantId: tenant })).toEqual({ person_id: s.person, roles: ['owner', 'professional'] });
    expect(await grantTenantOwner(deps, { tenantId: tenant, accountId: s.account, roles: ['owner', 'professional'] }, { ...audit(), tenantId: tenant })).toEqual({ person_id: s.person, roles: ['owner', 'professional'] });
    expect(dropped.length).toBe(2);
    const rows = await env.db.selectFrom('identity_tenant_membership').select('role').where('person_id', '=', Buffer.from(s.person.replace(/-/g, ''), 'hex')).execute();
    expect(rows).toHaveLength(2);
    const trail = (await readAuditOutbox(env.db, 'identity')).filter((x) => x.action === 'internal.identity.tenant_owner_grant');
    expect(trail).toHaveLength(1);
    expect(trail[0]).toMatchObject({ tenant_id: tenant, target: { type: 'staff_account', id: s.account }, details: { roles: ['owner', 'professional'] } });
    const joined = await env.db.selectFrom('identity_outbox').select('event_type').where('event_type', '=', 'identity.staff.joined.v1').execute();
    expect(joined.length).toBeGreaterThanOrEqual(2);
  });

  it('tenant com outro Proprietário → 409; conta inexistente ou da Gestão → 404; sem owner → 400', async () => {
    const tenant = newId();
    const first = await createStaff(env);
    await addMember(env, first.person, tenant, 'owner');
    const other = await createStaff(env);
    await expect(grantTenantOwner({ db: env.db }, { tenantId: tenant, accountId: other.account, roles: ['owner'] })).rejects.toMatchObject({ code: 'identity.tenant_has_owner', status: 409 });
    await expect(grantTenantOwner({ db: env.db }, { tenantId: newId(), accountId: newId(), roles: ['owner'] })).rejects.toMatchObject({ status: 404 });
    const admin = await createStaff(env, { kind: 'platform_admin' });
    await expect(grantTenantOwner({ db: env.db }, { tenantId: newId(), accountId: admin.account, roles: ['owner'] })).rejects.toMatchObject({ status: 404 });
    await expect(grantTenantOwner({ db: env.db }, { tenantId: newId(), accountId: first.account, roles: ['professional'] })).rejects.toMatchObject({ status: 400 });
  });
});

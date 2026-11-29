import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { authzContextOf } from './context.ts';
import { recordPrivileged } from './privileged.ts';

// T043/T045 — contexto de autorização a partir dos vínculos e registro privilegiado append-only.
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const T = '0190f0a1-0000-7000-8000-00000000000a';
const T2 = '0190f0a1-0000-7000-8000-00000000000b';

async function staff(): Promise<{ account: string; person: string }> {
  const person = newId();
  const account = newId();
  await env.db.insertInto('identity_person').values({ person_id: uuidToBin(person), display_name: env.crypto.seal('identity_person.display_name', 'Dona') }).execute();
  const email = `${account}@sintetico.test`;
  await env.db
    .insertInto('identity_staff_account')
    .values({ account_id: uuidToBin(account), person_id: uuidToBin(person), email: env.crypto.seal('identity_staff_account.email', email), email_hmac: env.crypto.hash('email', email), email_verified_at: new Date(), password_hash: null, mfa_totp_secret: null, mfa_enrolled_at: new Date(), locked_until: null, state: 'active', kind: 'tenant_staff' })
    .execute();
  return { account, person };
}
const member = (person: string, tenant: string, role: 'owner' | 'manager' | 'receptionist' | 'professional', extra: { branch_scope?: string[]; grants?: string[]; state?: 'active' | 'removed' } = {}) =>
  env.db
    .insertInto('identity_tenant_membership')
    .values({ membership_id: uuidToBin(newId()), tenant_id: uuidToBin(tenant), person_id: uuidToBin(person), role, branch_scope: extra.branch_scope ? JSON.stringify(extra.branch_scope) : null, grants: extra.grants ? JSON.stringify(extra.grants) : null, state: extra.state ?? 'active' })
    .execute();
const actor = (subject: string, tenant?: string) => ({ kind: 'staff' as const, subject_id: subject, session_id: newId(), tenant_id: tenant, auth_time: 0 });

describe('contexto de autorização', () => {
  it('papéis da pessoa no tenant ativo, somados, com filiais e permissões; nada de outro tenant ou removido', async () => {
    const s = await staff();
    await member(s.person, T, 'manager', { branch_scope: ['b1'], grants: ['manager.billing.view'] });
    await member(s.person, T, 'professional');
    await member(s.person, T, 'receptionist', { state: 'removed' });
    await member(s.person, T2, 'owner');
    const ctx = await authzContextOf(env.db, actor(s.account, T));
    expect(ctx.subject_id).toBe(s.person);
    expect(ctx.roles).toEqual(
      expect.arrayContaining([
        { role: 'manager', tenant_id: T, branch_scope: ['b1'], grants: ['manager.billing.view'] },
        { role: 'professional', tenant_id: T, branch_scope: null, grants: [] },
      ]),
    );
    expect(ctx.roles).toHaveLength(2);
    // Sem tenant ativo: só o papel técnico `staff_no_tenant` (correção de 2026-11-29, REQ-IDN-083).
    expect((await authzContextOf(env.db, actor(s.account))).roles).toEqual([{ role: 'staff_no_tenant' }]);
  });

  it('consumidor tem só o papel consumer', async () => {
    const id = newId();
    expect(await authzContextOf(env.db, { kind: 'consumer', subject_id: id, session_id: newId(), auth_time: 0 })).toEqual({ subject_id: id, roles: [{ role: 'consumer' }], version: 0 });
  });

  it('registro privilegiado é gravado e não pode ser alterado nem apagado pelo serviço', async () => {
    const s = await staff();
    const id = await recordPrivileged(env.db, actor(s.account, T), s.account, { action: 'team.invite', result: 'denied', ip: '203.0.113.9', request_id: newId(), profile: 'receptionist' });
    const row = await env.db.selectFrom('identity_privileged_action_log').selectAll().where('action_id', '=', uuidToBin(id)).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ action: 'team.invite', result: 'denied', actor_profile: 'receptionist' });
    await expect(sql`UPDATE koovela_identity.identity_privileged_action_log SET result = 'allowed'`.execute(env.db)).rejects.toThrow(/denied/i);
    await expect(sql`DELETE FROM koovela_identity.identity_privileged_action_log`.execute(env.db)).rejects.toThrow(/denied/i);
  });
});

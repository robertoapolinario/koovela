import { generate } from 'otplib';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { StaffAuthDeps } from '../staff/auth.ts';
import { hashSecret } from '../staff/password.ts';
import type { IdentityEnv } from './identity-env.ts';

/** Contas de equipe sintéticas para os testes do `identity` (spec 003, US3). */
export const RP = { id: 'koovela.localhost', name: 'Koovela', origins: ['http://painel.koovela.localhost'] } as const;
export const PASSWORD = 'correto-cavalo-bateria-grampo';

export const staffDeps = (env: IdentityEnv, now?: () => Date): StaffAuthDeps => ({ db: env.db, crypto: env.crypto, key: env.key, rp: RP, revoked: env.revoked, ...(now ? { now } : {}) });

export async function createStaff(env: IdentityEnv, opts: { email?: string; kind?: 'tenant_staff' | 'platform_admin'; verified?: boolean; totpSecret?: string } = {}) {
  const person = newId();
  const account = newId();
  const email = opts.email ?? `${account}@sintetico.test`;
  await env.db.insertInto('identity_person').values({ person_id: uuidToBin(person), display_name: env.crypto.seal('identity_person.display_name', 'Pessoa Sintética') }).execute();
  await env.db
    .insertInto('identity_staff_account')
    .values({
      account_id: uuidToBin(account),
      person_id: uuidToBin(person),
      email: env.crypto.seal('identity_staff_account.email', email),
      email_hmac: env.crypto.hash('email', email),
      email_verified_at: opts.verified === false ? null : new Date(),
      password_hash: await hashSecret(PASSWORD),
      mfa_totp_secret: opts.totpSecret ? env.crypto.seal('identity_staff_account.mfa_totp_secret', opts.totpSecret) : null,
      mfa_totp_last_step: null,
      mfa_enrolled_at: opts.totpSecret ? new Date() : null,
      locked_until: null,
      state: 'active',
      kind: opts.kind ?? 'tenant_staff',
    })
    .execute();
  return { person, account, email };
}

export async function addMember(env: IdentityEnv, person: string, tenant: string, role: 'owner' | 'manager' | 'receptionist' | 'professional', branches?: string[]) {
  const id = newId();
  await env.db
    .insertInto('identity_tenant_membership')
    .values({ membership_id: uuidToBin(id), tenant_id: uuidToBin(tenant), person_id: uuidToBin(person), role, branch_scope: branches ? JSON.stringify(branches) : null, grants: null, state: 'active' })
    .execute();
  return id;
}

export const totpAt = (secret: string, at: Date) => generate({ secret, epoch: Math.floor(at.getTime() / 1000) });

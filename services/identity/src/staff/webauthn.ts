import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Kysely, Transaction } from 'kysely';
import { jsonList, type IdentityDb } from '../db.ts';

/**
 * Passkey da equipe (spec 003, T052; research R4; data-model.md `webauthn_credential.*`): conta como
 * os dois fatores (verificação do usuário exigida). RP = domínio canônico do ambiente; a origem
 * aceita é a do painel, do back-office ou do app do colaborador.
 */
export interface RelyingParty {
  readonly id: string;
  readonly name: string;
  readonly origins: readonly string[];
}

export async function registrationOptions(db: Kysely<IdentityDb>, rp: RelyingParty, account: { readonly id: Buffer; readonly label: string }) {
  const existing = await db.selectFrom('identity_webauthn_credential').select(['credential_id', 'transports']).where('account_id', '=', account.id).execute();
  return generateRegistrationOptions({
    rpName: rp.name,
    rpID: rp.id,
    userName: account.label,
    userID: new Uint8Array(account.id),
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    excludeCredentials: existing.map((c) => ({ id: c.credential_id.toString('base64url'), ...(jsonList(c.transports) ? { transports: jsonList(c.transports) as string[] } : {}) })),
  });
}

export async function finishRegistration(trx: Transaction<IdentityDb>, rp: RelyingParty, accountId: Buffer, expectedChallenge: string, response: RegistrationResponseJSON, name: string): Promise<boolean> {
  const v = await verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin: [...rp.origins], expectedRPID: rp.id, requireUserVerification: true }).catch(() => undefined);
  if (!v?.verified || !v.registrationInfo) return false;
  const c = v.registrationInfo.credential;
  await trx
    .insertInto('identity_webauthn_credential')
    .values({ credential_id: Buffer.from(c.id, 'base64url'), account_id: accountId, public_key: Buffer.from(c.publicKey), sign_count: c.counter, transports: c.transports ? JSON.stringify(c.transports) : null, name: name.slice(0, 64) })
    .execute();
  return true;
}

export async function authenticationOptions(db: Kysely<IdentityDb>, rp: RelyingParty, accountId?: Buffer) {
  const creds = accountId ? await db.selectFrom('identity_webauthn_credential').select(['credential_id', 'transports']).where('account_id', '=', accountId).execute() : [];
  return generateAuthenticationOptions({
    rpID: rp.id,
    userVerification: 'required',
    ...(creds.length ? { allowCredentials: creds.map((c) => ({ id: c.credential_id.toString('base64url'), ...(jsonList(c.transports) ? { transports: jsonList(c.transports) as never } : {}) })) } : {}),
  });
}

/** Confere a asserção; devolve a conta dona da credencial (e atualiza o contador). */
export async function finishAuthentication(trx: Transaction<IdentityDb>, rp: RelyingParty, expectedChallenge: string, response: AuthenticationResponseJSON, now: Date): Promise<Buffer | undefined> {
  const id = Buffer.from(response.id, 'base64url');
  const cred = await trx.selectFrom('identity_webauthn_credential').selectAll().where('credential_id', '=', id).forUpdate().executeTakeFirst();
  if (!cred) return undefined;
  const v = await verifyAuthenticationResponse({
    response,
    expectedChallenge,
    expectedOrigin: [...rp.origins],
    expectedRPID: rp.id,
    requireUserVerification: true,
    credential: { id: response.id, publicKey: new Uint8Array(cred.public_key), counter: Number(cred.sign_count), ...(jsonList(cred.transports) ? { transports: jsonList(cred.transports) as never } : {}) },
  }).catch(() => undefined);
  if (!v?.verified) return undefined;
  await trx.updateTable('identity_webauthn_credential').set({ sign_count: v.authenticationInfo.newCounter, last_used_at: now }).where('credential_id', '=', id).execute();
  return cred.account_id;
}

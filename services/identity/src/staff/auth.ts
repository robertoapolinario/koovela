import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import type { Kysely, Selectable, Transaction } from 'kysely';
import { normalizeEmail } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { requestNoticeIn } from '../consumer/email-worker.ts';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb, Surface } from '../db.ts';
import { issueSessionIn, type IssuedSession } from '../sessions/issue.ts';
import { revokeSessionsIn, markRevoked, type RevocationList } from '../sessions/revoke.ts';
import type { SigningKey } from '../sessions/tokens.ts';
import { isLocked, recordFailure, resetFailures } from './lockout.ts';
import { hashSecret, verifySecret } from './password.ts';
import { issueRecoveryCodes, useRecoveryCode } from './recovery.ts';
import { newTotpSecret, totpUri, verifyTotp } from './totp.ts';
import { authenticationOptions, finishAuthentication, finishRegistration, registrationOptions, type RelyingParty } from './webauthn.ts';

/**
 * Entrada da equipe e da Gestão (spec 003, T051/T052/T054; research R4/R5; REQ-IDN-020..023/026/027):
 *   1. `login` (e-mail + senha): recusa igual para e-mail desconhecido e senha errada (com o mesmo
 *      custo de hash), conta a falha e bloqueia em 10 (aviso por e-mail); responde um desafio de
 *      segundo fator (5 min, até 5 tentativas). Sem fator cadastrado, o desafio é de cadastro;
 *   2. `mfa` (TOTP com janela ±1 e sem reuso do passo, ou código de recuperação) → sessão;
 *   3. cadastro: TOTP (segredo pendente cifrado no desafio) ou passkey; ao concluir, 10 códigos de
 *      recuperação e a sessão. Ninguém acessa dado sem segundo fator (REQ-IDN-021);
 *   4. passkey vale como os dois fatores;
 *   5. `stepUp` renova `auth_time`/`mfa_at` (ações sensíveis ≤ 5 min) e `switchTenant` emite nova
 *      credencial para outro tenant com vínculo ativo (a anterior cai).
 * Superfícies: `admin_web` só para a Gestão; `tenant_web`/`pro_app` só para equipe de tenant.
 */
export const CHALLENGE_TTL_MS = 5 * 60_000;
export const CHALLENGE_MAX_ATTEMPTS = 5;
type StaffSurface = Extract<Surface, 'tenant_web' | 'pro_app' | 'admin_web'>;
type Account = Selectable<IdentityDb['identity_staff_account']>;

export interface StaffAuthDeps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
  readonly key: SigningKey;
  readonly rp: RelyingParty;
  readonly revoked: RevocationList;
  readonly now?: () => Date;
}

export interface StaffAuthResult extends IssuedSession {
  readonly access_expires_at: string;
  readonly tenants: { tenant_id: string; roles: string[] }[];
  /** Só ao concluir o cadastro do segundo fator: mostrados uma vez. */
  readonly recovery_codes?: string[];
}

const loginFailed = () => new AppError('identity.login_failed', 401);
const challengeInvalid = () => new AppError('identity.mfa_invalid', 400);
// Hash de referência para gastar o mesmo tempo quando o e-mail não existe.
let dummyHash: Promise<string> | undefined;
const dummy = () => (dummyHash ??= hashSecret('koovela-dummy-password-0000'));

const surfaceAllowed = (a: Account, surface: StaffSurface) => (a.kind === 'platform_admin' ? surface === 'admin_web' : surface !== 'admin_web');

async function tenantsOf(trx: Transaction<IdentityDb> | Kysely<IdentityDb>, personId: Buffer) {
  const rows = await trx.selectFrom('identity_tenant_membership').select(['tenant_id', 'role']).where('person_id', '=', personId).where('state', '=', 'active').execute();
  const map = new Map<string, string[]>();
  for (const r of rows) map.set(binToUuid(r.tenant_id), [...(map.get(binToUuid(r.tenant_id)) ?? []), r.role]);
  return [...map].map(([tenant_id, roles]) => ({ tenant_id, roles: roles.sort() }));
}

async function openSession(trx: Transaction<IdentityDb>, deps: StaffAuthDeps, a: Account, surface: StaffSurface, now: Date, extra: { tenantId?: string; recovery?: string[]; authTime?: Date; mfaAt?: Date } = {}): Promise<StaffAuthResult> {
  if (a.state === 'deactivated') throw loginFailed();
  const tenants = a.kind === 'platform_admin' ? [] : await tenantsOf(trx, a.person_id);
  const active = extra.tenantId ?? (tenants.length === 1 ? tenants[0]?.tenant_id : undefined);
  const s = await issueSessionIn(trx, deps.key, {
    subjectKind: a.kind === 'platform_admin' ? 'platform_admin' : 'staff',
    subjectId: binToUuid(a.account_id),
    surface,
    activeTenantId: active,
    mfaAt: extra.mfaAt ?? now,
    authTime: extra.authTime ?? now,
    now,
  });
  await resetFailures(trx, a.account_id, now);
  await trx.updateTable('identity_staff_account').set({ state: 'active' }).where('account_id', '=', a.account_id).where('state', '=', 'temporarily_locked').execute();
  return { ...s, access_expires_at: new Date(now.getTime() + s.expires_in * 1000).toISOString(), tenants, ...(extra.recovery ? { recovery_codes: extra.recovery } : {}) };
}

async function newChallenge(trx: Transaction<IdentityDb>, accountId: Buffer | null, purpose: 'login' | 'enroll' | 'step_up', surface: StaffSurface, now: Date, extra: { sessionId?: Buffer; webauthn?: string } = {}): Promise<string> {
  const id = newId();
  await trx
    .insertInto('identity_mfa_challenge')
    .values({ challenge_id: uuidToBin(id), account_id: accountId, purpose, surface, session_id: extra.sessionId ?? null, webauthn_challenge: extra.webauthn ?? null, pending_totp_secret: null, expires_at: new Date(now.getTime() + CHALLENGE_TTL_MS), used_at: null })
    .execute();
  return id;
}

/** Desafio válido e travado para a transação; tentativa errada é contada pelo chamador. */
async function challengeFor(trx: Transaction<IdentityDb>, id: string, purposes: readonly string[], now: Date) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw challengeInvalid();
  const c = await trx.selectFrom('identity_mfa_challenge').selectAll().where('challenge_id', '=', uuidToBin(id)).forUpdate().executeTakeFirst();
  if (!c || c.used_at || c.expires_at.getTime() <= now.getTime() || Number(c.attempts) >= CHALLENGE_MAX_ATTEMPTS || !purposes.includes(c.purpose)) throw challengeInvalid();
  return c;
}
const accountOf = async (trx: Transaction<IdentityDb>, id: Buffer) => trx.selectFrom('identity_staff_account').selectAll().where('account_id', '=', id).forUpdate().executeTakeFirstOrThrow();

/** Executa e grava a tentativa errada mesmo quando a resposta é erro. */
async function inTx<T>(deps: StaffAuthDeps, fn: (trx: Transaction<IdentityDb>) => Promise<T | AppError>): Promise<T> {
  const r = await deps.db.transaction().execute(fn);
  if (r instanceof AppError) throw r;
  return r;
}

export async function login(deps: StaffAuthDeps, input: { readonly email: string; readonly password: string; readonly surface: StaffSurface }) {
  const now = deps.now?.() ?? new Date();
  const email = normalizeEmail(input.email);
  return inTx(deps, async (trx) => {
    const a = email ? await trx.selectFrom('identity_staff_account').selectAll().where('email_hmac', '=', deps.crypto.hash('email', email)).forUpdate().executeTakeFirst() : undefined;
    if (!a || !a.password_hash) {
      await verifySecret(await dummy(), input.password);
      return loginFailed();
    }
    if (isLocked(a, now)) return new AppError('identity.account_locked', 423);
    if (!(await verifySecret(a.password_hash, input.password))) {
      if (await recordFailure(trx, a.account_id, now)) {
        await trx.updateTable('identity_staff_account').set({ state: 'temporarily_locked' }).where('account_id', '=', a.account_id).where('state', '=', 'active').execute();
        await requestNoticeIn(trx, deps.crypto, { template: 'lockout', to: deps.crypto.open('identity_staff_account.email', a.email) });
      }
      return loginFailed();
    }
    if (!a.email_verified_at || a.state === 'deactivated' || !surfaceAllowed(a, input.surface)) return loginFailed();
    const enrolled = Boolean(a.mfa_enrolled_at);
    const id = await newChallenge(trx, a.account_id, enrolled ? 'login' : 'enroll', input.surface, now);
    const hasPasskey = await trx.selectFrom('identity_webauthn_credential').select('credential_id').where('account_id', '=', a.account_id).executeTakeFirst();
    const methods = enrolled ? [...(a.mfa_totp_secret ? ['totp'] : []), ...(hasPasskey ? ['passkey'] : []), 'recovery_code'] : [];
    return { mfa_challenge_id: id, methods, enrollment_required: !enrolled };
  });
}

export async function mfa(deps: StaffAuthDeps, input: { readonly challengeId: string; readonly method: 'totp' | 'recovery_code'; readonly code: string }): Promise<StaffAuthResult> {
  const now = deps.now?.() ?? new Date();
  return inTx(deps, async (trx) => {
    const c = await challengeFor(trx, input.challengeId, ['login'], now);
    const a = await accountOf(trx, c.account_id as Buffer);
    let ok = false;
    if (input.method === 'totp' && a.mfa_totp_secret) {
      const step = await verifyTotp(deps.crypto.open('identity_staff_account.mfa_totp_secret', a.mfa_totp_secret), input.code, { now, lastStep: a.mfa_totp_last_step });
      if (step !== undefined) {
        ok = true;
        await trx.updateTable('identity_staff_account').set({ mfa_totp_last_step: step }).where('account_id', '=', a.account_id).execute();
      }
    } else if (input.method === 'recovery_code') ok = await useRecoveryCode(trx, a.account_id, input.code, now);
    if (!ok) {
      await trx.updateTable('identity_mfa_challenge').set({ attempts: Number(c.attempts) + 1 }).where('challenge_id', '=', c.challenge_id).execute();
      return challengeInvalid();
    }
    await trx.updateTable('identity_mfa_challenge').set({ used_at: now }).where('challenge_id', '=', c.challenge_id).execute();
    return openSession(trx, deps, a, c.surface as StaffSurface, now);
  });
}

/** Cadastro do TOTP: segredo pendente cifrado no desafio; o QR vem do `otpauth://`. */
export async function startTotpEnrollment(deps: StaffAuthDeps, challengeId: string): Promise<{ secret: string; otpauth_uri: string }> {
  const now = deps.now?.() ?? new Date();
  return inTx(deps, async (trx) => {
    const c = await challengeFor(trx, challengeId, ['enroll'], now);
    const a = await accountOf(trx, c.account_id as Buffer);
    const secret = newTotpSecret();
    await trx.updateTable('identity_mfa_challenge').set({ pending_totp_secret: deps.crypto.seal('identity_mfa_challenge.pending_totp_secret', secret) }).where('challenge_id', '=', c.challenge_id).execute();
    return { secret, otpauth_uri: totpUri(secret, deps.crypto.open('identity_staff_account.email', a.email)) };
  });
}

export async function confirmTotpEnrollment(deps: StaffAuthDeps, challengeId: string, code: string): Promise<StaffAuthResult> {
  const now = deps.now?.() ?? new Date();
  return inTx(deps, async (trx) => {
    const c = await challengeFor(trx, challengeId, ['enroll'], now);
    if (!c.pending_totp_secret) return challengeInvalid();
    const secret = deps.crypto.open('identity_mfa_challenge.pending_totp_secret', c.pending_totp_secret);
    const step = await verifyTotp(secret, code, { now });
    if (step === undefined) {
      await trx.updateTable('identity_mfa_challenge').set({ attempts: Number(c.attempts) + 1 }).where('challenge_id', '=', c.challenge_id).execute();
      return challengeInvalid();
    }
    await trx
      .updateTable('identity_staff_account')
      .set({ mfa_totp_secret: deps.crypto.seal('identity_staff_account.mfa_totp_secret', secret), mfa_totp_last_step: step, mfa_enrolled_at: now, updated_at: now })
      .where('account_id', '=', c.account_id as Buffer)
      .execute();
    await trx.updateTable('identity_mfa_challenge').set({ used_at: now, pending_totp_secret: null }).where('challenge_id', '=', c.challenge_id).execute();
    const recovery = await issueRecoveryCodes(trx, c.account_id as Buffer);
    return openSession(trx, deps, await accountOf(trx, c.account_id as Buffer), c.surface as StaffSurface, now, { recovery });
  });
}

/**
 * Opções de passkey: `register` (cadastro do fator, com o desafio de cadastro) ou `authenticate`
 * (login sem senha; com e-mail limita às passkeys da conta). O desafio WebAuthn fica no desafio.
 */
export async function passkeyOptions(deps: StaffAuthDeps, input: { readonly purpose: 'register' | 'authenticate'; readonly mfaChallengeId?: string | undefined; readonly surface: StaffSurface }) {
  const now = deps.now?.() ?? new Date();
  return inTx(deps, async (trx) => {
    if (input.purpose === 'register') {
      const c = await challengeFor(trx, input.mfaChallengeId ?? '', ['enroll'], now);
      const a = await accountOf(trx, c.account_id as Buffer);
      const options = await registrationOptions(deps.db, deps.rp, { id: a.account_id, label: deps.crypto.open('identity_staff_account.email', a.email) });
      await trx.updateTable('identity_mfa_challenge').set({ webauthn_challenge: options.challenge }).where('challenge_id', '=', c.challenge_id).execute();
      return { mfa_challenge_id: input.mfaChallengeId as string, options };
    }
    const options = await authenticationOptions(deps.db, deps.rp);
    const id = await newChallenge(trx, null, 'login', input.surface, now, { webauthn: options.challenge });
    return { mfa_challenge_id: id, options };
  });
}

export async function passkeyVerify(
  deps: StaffAuthDeps,
  input: { readonly mfaChallengeId: string; readonly registration?: RegistrationResponseJSON; readonly authentication?: AuthenticationResponseJSON; readonly name?: string },
): Promise<StaffAuthResult> {
  const now = deps.now?.() ?? new Date();
  return inTx(deps, async (trx) => {
    const c = await challengeFor(trx, input.mfaChallengeId, ['login', 'enroll'], now);
    const fail = async () => {
      await trx.updateTable('identity_mfa_challenge').set({ attempts: Number(c.attempts) + 1 }).where('challenge_id', '=', c.challenge_id).execute();
      return challengeInvalid();
    };
    if (!c.webauthn_challenge) return fail();
    if (c.purpose === 'enroll') {
      if (!input.registration || !(await finishRegistration(trx, deps.rp, c.account_id as Buffer, c.webauthn_challenge, input.registration, input.name ?? 'Passkey'))) return fail();
      await trx.updateTable('identity_staff_account').set({ mfa_enrolled_at: now, updated_at: now }).where('account_id', '=', c.account_id as Buffer).execute();
      await trx.updateTable('identity_mfa_challenge').set({ used_at: now }).where('challenge_id', '=', c.challenge_id).execute();
      const recovery = await issueRecoveryCodes(trx, c.account_id as Buffer);
      return openSession(trx, deps, await accountOf(trx, c.account_id as Buffer), c.surface as StaffSurface, now, { recovery });
    }
    const accountId = input.authentication ? await finishAuthentication(trx, deps.rp, c.webauthn_challenge, input.authentication, now) : undefined;
    if (!accountId || (c.account_id && !c.account_id.equals(accountId))) return fail();
    const a = await accountOf(trx, accountId);
    if (isLocked(a, now) || !a.email_verified_at || !surfaceAllowed(a, c.surface as StaffSurface)) return fail();
    await trx.updateTable('identity_mfa_challenge').set({ used_at: now, account_id: accountId }).where('challenge_id', '=', c.challenge_id).execute();
    return openSession(trx, deps, a, c.surface as StaffSurface, now);
  });
}

/** Reautenticação (≤ 5 min para ações sensíveis): novo access com `auth_time` atual, mesma sessão. */
export async function stepUp(deps: StaffAuthDeps, input: { readonly sessionId: string; readonly accountId: string; readonly method: 'totp' | 'recovery_code'; readonly code: string }): Promise<StaffAuthResult> {
  const now = deps.now?.() ?? new Date();
  return inTx(deps, async (trx) => {
    const s = await trx.selectFrom('identity_session').selectAll().where('session_id', '=', uuidToBin(input.sessionId)).forUpdate().executeTakeFirst();
    if (!s || s.revoked_at || binToUuid(s.subject_id) !== input.accountId) return new AppError('identity.token_invalid', 401);
    const a = await accountOf(trx, s.subject_id);
    let ok = false;
    if (input.method === 'totp' && a.mfa_totp_secret) {
      const step = await verifyTotp(deps.crypto.open('identity_staff_account.mfa_totp_secret', a.mfa_totp_secret), input.code, { now, lastStep: a.mfa_totp_last_step });
      if (step !== undefined) {
        ok = true;
        await trx.updateTable('identity_staff_account').set({ mfa_totp_last_step: step }).where('account_id', '=', a.account_id).execute();
      }
    } else if (input.method === 'recovery_code') ok = await useRecoveryCode(trx, a.account_id, input.code, now);
    if (!ok) {
      if (await recordFailure(trx, a.account_id, now)) await requestNoticeIn(trx, deps.crypto, { template: 'lockout', to: deps.crypto.open('identity_staff_account.email', a.email) });
      return challengeInvalid();
    }
    // Nova sessão com o mesmo tenant ativo; a anterior cai (auth_time vem da emissão).
    const result = await openSession(trx, deps, a, s.surface as StaffSurface, now, s.active_tenant_id ? { tenantId: binToUuid(s.active_tenant_id) } : {});
    await revokeSessionsIn(trx, [s.session_id], 'user', { correlationId: newId(), tenantId: s.active_tenant_id ? binToUuid(s.active_tenant_id) : null, now });
    return result;
  }).then(async (r) => {
    await markRevoked(deps.revoked, [input.sessionId]);
    return r;
  });
}

/** Troca de tenant ativo: só tenant com vínculo ativo; emite nova credencial e encerra a anterior. */
export async function switchTenant(deps: StaffAuthDeps, input: { readonly sessionId: string; readonly accountId: string; readonly tenantId: string }): Promise<StaffAuthResult> {
  const now = deps.now?.() ?? new Date();
  const r = await inTx(deps, async (trx) => {
    const s = await trx.selectFrom('identity_session').selectAll().where('session_id', '=', uuidToBin(input.sessionId)).forUpdate().executeTakeFirst();
    if (!s || s.revoked_at || binToUuid(s.subject_id) !== input.accountId || s.subject_kind !== 'staff') return new AppError('identity.token_invalid', 401);
    const a = await accountOf(trx, s.subject_id);
    const has = await trx.selectFrom('identity_tenant_membership').select('membership_id').where('person_id', '=', a.person_id).where('tenant_id', '=', uuidToBin(input.tenantId)).where('state', '=', 'active').executeTakeFirst();
    if (!has) return new AppError('platform.not_found', 404);
    const out = await openSession(trx, deps, a, s.surface as StaffSurface, now, { tenantId: input.tenantId, authTime: s.auth_time, ...(s.mfa_at ? { mfaAt: s.mfa_at } : {}) });
    await revokeSessionsIn(trx, [s.session_id], 'user', { correlationId: newId(), tenantId: s.active_tenant_id ? binToUuid(s.active_tenant_id) : null, now });
    return out;
  });
  await markRevoked(deps.revoked, [input.sessionId]);
  return r;
}

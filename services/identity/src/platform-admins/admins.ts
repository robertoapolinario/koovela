import { createHash, randomBytes } from 'node:crypto';
import type { Kysely } from 'kysely';
import { normalizeEmail } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { requestNoticeIn } from '../consumer/email-worker.ts';
import type { IdentityCrypto } from '../crypto.ts';
import type { AdminProfile, IdentityDb } from '../db.ts';
import { publish } from '../events.ts';
import { markRevoked, revokeSessionsIn, type RevocationList } from '../sessions/revoke.ts';
import { CHALLENGE_TTL_MS } from '../staff/auth.ts';
import { assertStrongPassword, hashSecret, type BreachCheck } from '../staff/password.ts';
import { recordIdentityAudit, type IdentityAudit } from '../audit.ts';

/**
 * Contas da Gestão (spec 003, T065; REQ-IDN-021/028/055; data-model.md `platform_admin_profile.*`):
 *   - criadas e desativadas só pelo SRE (a autorização da borda aplica a matriz; aqui o domínio
 *     confere de novo o perfil de quem pede);
 *   - perfis Suporte (níveis N1/N2), Financeiro/Ops, Comercial/Growth e SRE;
 *   - a conta nasce `invited`, sem senha: o link de ativação (uso único, 72 h) define a senha e abre o
 *     cadastro obrigatório do segundo fator no back-office (`admin_web`);
 *   - desativar revoga todas as sessões da conta (inclusive as de suporte abertas por ela) e publica o
 *     lembrete de rotação de segredos; o último SRE ativo não pode ser desativado;
 *   - o primeiro SRE sai pelo CLI (`pnpm koovela staff create-sre`), pela rota interna.
 */
export const ACTIVATION_TTL_MS = 72 * 3_600_000;

export interface AdminsDeps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
  readonly revoked: RevocationList;
  readonly breached: BreachCheck;
  readonly now?: () => Date;
}

export interface AdminView {
  readonly account_id: string;
  readonly display_name: string;
  readonly email: string;
  readonly profile: AdminProfile;
  readonly support_level: 'n1' | 'n2' | null;
  readonly state: 'invited' | 'active' | 'deactivated';
  readonly mfa_enrolled: boolean;
}

const tokenHash = (t: string) => createHash('sha256').update(t, 'utf8').digest();

/** Perfil ativo de uma conta da Gestão (ou `undefined`). */
export async function profileOf(db: Kysely<IdentityDb>, accountId: string): Promise<AdminProfile | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) return undefined;
  const p = await db
    .selectFrom('identity_platform_admin_profile as p')
    .innerJoin('identity_staff_account as a', 'a.account_id', 'p.account_id')
    .select(['p.profile', 'p.state', 'a.state as account_state'])
    .where('p.account_id', '=', uuidToBin(accountId))
    .executeTakeFirst();
  return p && p.state === 'active' && p.account_state !== 'deactivated' ? p.profile : undefined;
}

async function assertSre(db: Kysely<IdentityDb>, actorAccountId: string | null): Promise<void> {
  if (actorAccountId === null) return; // bootstrap pelo CLI (credencial de serviço)
  if ((await profileOf(db, actorAccountId)) !== 'sre') throw new AppError('authz.forbidden', 403);
}

export async function createPlatformAdmin(
  deps: AdminsDeps,
  input: { readonly email: string; readonly displayName?: string | undefined; readonly profile: AdminProfile; readonly supportLevel?: 'n1' | 'n2' | undefined; readonly actorAccountId: string | null; readonly audit?: IdentityAudit | undefined },
): Promise<{ account_id: string }> {
  const now = deps.now?.() ?? new Date();
  await assertSre(deps.db, input.actorAccountId);
  const email = normalizeEmail(input.email);
  if (!email) throw new AppError('identity.email_invalid', 422);
  if (input.profile !== 'support' && input.supportLevel) throw new AppError('platform.validation', 400);
  return deps.db.transaction().execute(async (trx) => {
    const h = deps.crypto.hash('email', email);
    if (await trx.selectFrom('identity_staff_account').select('account_id').where('email_hmac', '=', h).executeTakeFirst()) throw new AppError('identity.account_exists', 409);
    const person = newId();
    const account = newId();
    const name = input.displayName?.trim().slice(0, 120) || email.split('@')[0] || 'Gestão';
    await trx.insertInto('identity_person').values({ person_id: uuidToBin(person), display_name: deps.crypto.seal('identity_person.display_name', name) }).execute();
    await trx
      .insertInto('identity_staff_account')
      .values({
        account_id: uuidToBin(account),
        person_id: uuidToBin(person),
        email: deps.crypto.seal('identity_staff_account.email', email),
        email_hmac: h,
        email_verified_at: null,
        password_hash: null,
        mfa_totp_secret: null,
        mfa_totp_last_step: null,
        mfa_enrolled_at: null,
        locked_until: null,
        state: 'invited',
        kind: 'platform_admin',
      })
      .execute();
    await trx
      .insertInto('identity_platform_admin_profile')
      .values({ account_id: uuidToBin(account), profile: input.profile, support_level: input.profile === 'support' ? (input.supportLevel ?? 'n1') : null, created_by: input.actorAccountId ? uuidToBin(input.actorAccountId) : Buffer.alloc(16), state: 'active' })
      .execute();
    const token = randomBytes(32).toString('base64url');
    await trx
      .insertInto('identity_email_verification')
      .values({ token_hash: tokenHash(token), subject_kind: 'staff', subject_id: uuidToBin(account), email_hmac: h, expires_at: new Date(now.getTime() + ACTIVATION_TTL_MS), used_at: null })
      .execute();
    await requestNoticeIn(trx, deps.crypto, { template: 'admin_activation', to: email, token });
    await recordIdentityAudit(trx, input.audit, { action: input.actorAccountId ? 'platform_admin.create' : 'internal.identity.platform_admin_bootstrap', target: { type: 'platform_admin', id: account }, details: { profile: input.profile } });
    await publish(trx, 'identity.platform_admin.created.v1', { account_id: account, profile: input.profile }, { correlationId: newId(), ...(input.actorAccountId ? { actor: { type: 'user' as const, id: input.actorAccountId } } : {}) });
    return { account_id: account };
  });
}

/** Ativação: senha forte, e-mail confirmado (o link chegou nele) e o desafio de cadastro do segundo fator. */
export async function activatePlatformAdmin(deps: AdminsDeps, input: { readonly token: string; readonly password: string }): Promise<{ mfa_challenge_id: string }> {
  const now = deps.now?.() ?? new Date();
  await assertStrongPassword(input.password, deps.breached);
  const hash = await hashSecret(input.password);
  return deps.db.transaction().execute(async (trx) => {
    const v = await trx.selectFrom('identity_email_verification').selectAll().where('token_hash', '=', tokenHash(input.token)).forUpdate().executeTakeFirst();
    if (!v || v.used_at || v.expires_at.getTime() <= now.getTime() || v.subject_kind !== 'staff') throw new AppError('identity.email_link_invalid', 400);
    const a = await trx.selectFrom('identity_staff_account').select(['account_id', 'state', 'kind']).where('account_id', '=', v.subject_id).forUpdate().executeTakeFirst();
    if (!a || a.kind !== 'platform_admin' || a.state !== 'invited') throw new AppError('identity.email_link_invalid', 400);
    await trx.updateTable('identity_email_verification').set({ used_at: now }).where('token_hash', '=', v.token_hash).execute();
    await trx.updateTable('identity_staff_account').set({ password_hash: hash, email_verified_at: now, state: 'active', updated_at: now }).where('account_id', '=', a.account_id).execute();
    const challenge = newId();
    await trx
      .insertInto('identity_mfa_challenge')
      .values({ challenge_id: uuidToBin(challenge), account_id: a.account_id, purpose: 'enroll', surface: 'admin_web', session_id: null, webauthn_challenge: null, pending_totp_secret: null, expires_at: new Date(now.getTime() + CHALLENGE_TTL_MS * 6), used_at: null })
      .execute();
    return { mfa_challenge_id: challenge };
  });
}

export async function deactivatePlatformAdmin(deps: AdminsDeps, input: { readonly accountId: string; readonly actorAccountId: string; readonly audit?: IdentityAudit | undefined }): Promise<void> {
  const now = deps.now?.() ?? new Date();
  await assertSre(deps.db, input.actorAccountId);
  if (!/^[0-9a-f-]{36}$/i.test(input.accountId)) throw new AppError('platform.not_found', 404);
  const revoked = await deps.db.transaction().execute(async (trx) => {
    await recordIdentityAudit(trx, input.audit, { action: 'platform_admin.deactivate', target: { type: 'platform_admin', id: input.accountId } });
    const id = uuidToBin(input.accountId);
    const p = await trx.selectFrom('identity_platform_admin_profile').select(['profile', 'state']).where('account_id', '=', id).forUpdate().executeTakeFirst();
    if (!p || p.state !== 'active') throw new AppError('platform.not_found', 404);
    if (p.profile === 'sre') {
      const sres = await trx.selectFrom('identity_platform_admin_profile').select('account_id').where('profile', '=', 'sre').where('state', '=', 'active').forUpdate().execute();
      if (!sres.some((s) => !s.account_id.equals(id))) throw new AppError('identity.last_sre', 409);
    }
    await trx.updateTable('identity_platform_admin_profile').set({ state: 'deactivated' }).where('account_id', '=', id).execute();
    await trx.updateTable('identity_staff_account').set({ state: 'deactivated', updated_at: now }).where('account_id', '=', id).execute();
    // Sessões da conta e as de suporte abertas por ela.
    const own = await trx.selectFrom('identity_session').select('session_id').where('subject_id', '=', id).where('revoked_at', 'is', null).execute();
    const supports = await trx.selectFrom('identity_support_session').select('support_session_id').where('agent_account_id', '=', id).where('ended_at', 'is', null).execute();
    const supportSessions = supports.length
      ? await trx.selectFrom('identity_session').select('session_id').where('subject_kind', '=', 'support').where('subject_id', 'in', supports.map((s) => s.support_session_id)).where('revoked_at', 'is', null).execute()
      : [];
    if (supports.length) await trx.updateTable('identity_support_session').set({ ended_at: now, end_reason: 'agent' }).where('support_session_id', 'in', supports.map((s) => s.support_session_id)).execute();
    const out = await revokeSessionsIn(trx, [...own, ...supportSessions].map((s) => s.session_id), 'account_deactivated', { correlationId: newId(), now });
    await publish(trx, 'identity.platform_admin.deactivated.v1', { account_id: input.accountId, profile: p.profile, rotate_secrets_reminder: true }, { correlationId: newId(), actor: { type: 'user', id: input.actorAccountId } });
    return out;
  });
  await markRevoked(deps.revoked, revoked);
}

export async function listPlatformAdmins(deps: Pick<AdminsDeps, 'db' | 'crypto'>): Promise<AdminView[]> {
  const rows = await deps.db
    .selectFrom('identity_platform_admin_profile as p')
    .innerJoin('identity_staff_account as a', 'a.account_id', 'p.account_id')
    .innerJoin('identity_person as pe', 'pe.person_id', 'a.person_id')
    .select(['a.account_id', 'a.email', 'a.state', 'a.mfa_enrolled_at', 'p.profile', 'p.support_level', 'pe.display_name'])
    .orderBy('a.created_at')
    .execute();
  return rows.map((r) => ({
    account_id: binToUuid(r.account_id),
    display_name: deps.crypto.open('identity_person.display_name', r.display_name),
    email: deps.crypto.open('identity_staff_account.email', r.email),
    profile: r.profile,
    support_level: r.support_level,
    state: r.state === 'deactivated' ? 'deactivated' : r.state === 'invited' ? 'invited' : 'active',
    mfa_enrolled: Boolean(r.mfa_enrolled_at),
  }));
}

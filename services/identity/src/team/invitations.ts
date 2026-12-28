import { createHash, randomBytes } from 'node:crypto';
import type { Kysely } from 'kysely';
import { normalizeEmail } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { requestNoticeIn } from '../consumer/email-worker.ts';
import type { IdentityCrypto } from '../crypto.ts';
import { jsonList, type IdentityDb, type Surface, type TenantRole } from '../db.ts';
import { publish } from '../events.ts';
import { assertStrongPassword, hashSecret, type BreachCheck } from '../staff/password.ts';
import { CHALLENGE_TTL_MS } from '../staff/auth.ts';
import { recordIdentityAudit, type IdentityAudit } from '../audit.ts';

/**
 * Convites da equipe (spec 003, T053; REQ-IDN-007/024; data-model.md `invitation.*`): o token de uso
 * único vai por e-mail e só o hash fica guardado; vale 7 dias. Convite novo para o mesmo e-mail no
 * mesmo tenant revoga o anterior. No aceite:
 *   - e-mail sem conta → cria a `person` global e a `staff_account` (senha forte; o e-mail fica
 *     confirmado, porque o link chegou nele) e devolve o desafio de cadastro do segundo fator;
 *   - e-mail com conta → reaproveita a pessoa (uma pessoa, um login; REQ-IDN-007) e só cria o vínculo;
 *   - grava quem aceitou e quando (`accepted_by_person_id`, `accepted_at`).
 * `pnpm koovela staff create-owner` usa este mesmo caminho (convite de Proprietário pelo sistema).
 */
export const INVITATION_TTL_MS = 7 * 24 * 3_600_000;
/** Convidante "sistema" (CLI de criação do primeiro Proprietário). */
export const SYSTEM_INVITER = '00000000-0000-7000-8000-000000000000';

export interface InvitationDeps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
  readonly breached: BreachCheck;
  readonly now?: () => Date;
}

const tokenHash = (token: string) => createHash('sha256').update(token, 'utf8').digest();
const invalid = () => new AppError('identity.invitation_expired', 410);

export async function createInvitation(
  deps: InvitationDeps,
  input: { readonly tenantId: string; readonly email: string; readonly role: TenantRole; readonly branchIds?: readonly string[] | undefined; readonly invitedBy: string; readonly audit?: IdentityAudit | undefined; readonly auditAction?: 'team.invite' | 'internal.identity.owner_invite' | 'internal.identity.staff_invite' },
): Promise<{ invitation_id: string; expires_at: string }> {
  const now = deps.now?.() ?? new Date();
  const email = normalizeEmail(input.email);
  if (!email) throw new AppError('identity.email_invalid', 422);
  const scoped = input.role === 'manager' || input.role === 'receptionist';
  if (scoped && !input.branchIds?.length) throw new AppError('identity.branch_required', 422);
  return deps.db.transaction().execute(async (trx) => {
    const t = uuidToBin(input.tenantId);
    const h = deps.crypto.hash('email', email);
    await trx.updateTable('identity_invitation').set({ state: 'revoked' }).where('tenant_id', '=', t).where('email_hmac', '=', h).where('state', '=', 'pending').execute();
    const id = newId();
    const token = randomBytes(32).toString('base64url');
    const expires = new Date(now.getTime() + INVITATION_TTL_MS);
    await trx
      .insertInto('identity_invitation')
      .values({
        invitation_id: uuidToBin(id),
        tenant_id: t,
        email: deps.crypto.seal('identity_invitation.email', email),
        email_hmac: h,
        role: input.role,
        branch_scope: scoped ? JSON.stringify(input.branchIds) : null,
        invited_by: uuidToBin(input.invitedBy),
        token_hash: tokenHash(token),
        expires_at: expires,
        state: 'pending',
        accepted_by_person_id: null,
        accepted_at: null,
      })
      .execute();
    await requestNoticeIn(trx, deps.crypto, { template: 'invitation', to: email, token });
    await recordIdentityAudit(trx, input.audit, { action: input.auditAction ?? 'team.invite', tenantId: input.tenantId, target: { type: 'invitation', id }, details: { role: input.role } });
    await publish(trx, 'identity.staff.invited.v1', { invitation_id: id, role: input.role }, { correlationId: newId(), tenantId: input.tenantId, ...(input.invitedBy !== SYSTEM_INVITER ? { actor: { type: 'user' as const, id: input.invitedBy } } : {}) });
    return { invitation_id: id, expires_at: expires.toISOString() };
  });
}

export async function revokeInvitation(deps: Pick<InvitationDeps, 'db'>, input: { readonly tenantId: string; readonly invitationId: string }): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(input.invitationId)) throw new AppError('platform.not_found', 404);
  const r = await deps.db
    .updateTable('identity_invitation')
    .set({ state: 'revoked' })
    .where('invitation_id', '=', uuidToBin(input.invitationId))
    .where('tenant_id', '=', uuidToBin(input.tenantId))
    .where('state', '=', 'pending')
    .executeTakeFirst();
  if (Number(r.numUpdatedRows) !== 1) throw new AppError('platform.not_found', 404);
}

export interface AcceptResult {
  readonly tenant_id: string;
  /** Conta nova: cadastrar o segundo fator com este desafio. Conta existente: entrar normalmente. */
  readonly mfa_challenge_id?: string;
  readonly enrollment_required: boolean;
}

export async function acceptInvitation(
  deps: InvitationDeps,
  input: { readonly token: string; readonly displayName?: string | undefined; readonly password?: string | undefined; readonly surface?: Extract<Surface, 'tenant_web' | 'pro_app'> },
): Promise<AcceptResult> {
  const now = deps.now?.() ?? new Date();
  // A força da senha é conferida antes da transação (chamada externa ao HIBP).
  const checkPassword = async () => {
    if (!input.password) throw new AppError('identity.password_weak', 422);
    await assertStrongPassword(input.password, deps.breached);
  };
  const pre = await deps.db.selectFrom('identity_invitation').select(['email_hmac']).where('token_hash', '=', tokenHash(input.token)).executeTakeFirst();
  if (!pre) throw invalid();
  const existing = await deps.db.selectFrom('identity_staff_account').select('account_id').where('email_hmac', '=', pre.email_hmac).executeTakeFirst();
  if (!existing) await checkPassword();
  const passwordHash = existing ? null : await hashSecret(input.password as string);
  return deps.db.transaction().execute(async (trx) => {
    const inv = await trx.selectFrom('identity_invitation').selectAll().where('token_hash', '=', tokenHash(input.token)).forUpdate().executeTakeFirst();
    if (!inv || inv.state !== 'pending' || inv.expires_at.getTime() <= now.getTime()) throw invalid();
    const email = deps.crypto.open('identity_invitation.email', inv.email);
    let account = await trx.selectFrom('identity_staff_account').select(['account_id', 'person_id', 'kind', 'state']).where('email_hmac', '=', inv.email_hmac).forUpdate().executeTakeFirst();
    let challenge: string | undefined;
    if (account && (account.kind !== 'tenant_staff' || account.state === 'deactivated')) throw invalid();
    if (!account) {
      const name = input.displayName?.trim().slice(0, 120);
      if (!name) throw new AppError('platform.validation', 400);
      const person = newId();
      const accountId = newId();
      await trx.insertInto('identity_person').values({ person_id: uuidToBin(person), display_name: deps.crypto.seal('identity_person.display_name', name) }).execute();
      await trx
        .insertInto('identity_staff_account')
        .values({
          account_id: uuidToBin(accountId),
          person_id: uuidToBin(person),
          email: deps.crypto.seal('identity_staff_account.email', email),
          email_hmac: inv.email_hmac,
          email_verified_at: now,
          password_hash: passwordHash,
          mfa_totp_secret: null,
          mfa_totp_last_step: null,
          mfa_enrolled_at: null,
          locked_until: null,
          state: 'active',
          kind: 'tenant_staff',
        })
        .execute();
      account = { account_id: uuidToBin(accountId), person_id: uuidToBin(person), kind: 'tenant_staff', state: 'active' };
      challenge = newId();
      await trx
        .insertInto('identity_mfa_challenge')
        .values({ challenge_id: uuidToBin(challenge), account_id: account.account_id, purpose: 'enroll', surface: input.surface ?? 'tenant_web', session_id: null, webauthn_challenge: null, pending_totp_secret: null, expires_at: new Date(now.getTime() + CHALLENGE_TTL_MS * 6), used_at: null })
        .execute();
    }
    const scope = jsonList(inv.branch_scope);
    const scopeText = scope ? JSON.stringify(scope) : null;
    const dup = await trx.selectFrom('identity_tenant_membership').select(['membership_id', 'state']).where('tenant_id', '=', inv.tenant_id).where('person_id', '=', account.person_id).where('role', '=', inv.role).executeTakeFirst();
    if (dup) {
      await trx.updateTable('identity_tenant_membership').set({ state: 'active', branch_scope: scopeText, updated_at: now }).where('membership_id', '=', dup.membership_id).execute();
    } else {
      await trx.insertInto('identity_tenant_membership').values({ membership_id: uuidToBin(newId()), tenant_id: inv.tenant_id, person_id: account.person_id, role: inv.role, branch_scope: scopeText, grants: null, state: 'active' }).execute();
    }
    await trx.updateTable('identity_invitation').set({ state: 'accepted', accepted_by_person_id: account.person_id, accepted_at: now }).where('invitation_id', '=', inv.invitation_id).execute();
    const tenantId = binToUuid(inv.tenant_id);
    await publish(trx, 'identity.staff.joined.v1', { invitation_id: binToUuid(inv.invitation_id), person_id: binToUuid(account.person_id), role: inv.role }, { correlationId: newId(), tenantId });
    return challenge ? { tenant_id: tenantId, mfa_challenge_id: challenge, enrollment_required: true } : { tenant_id: tenantId, enrollment_required: false };
  });
}

export interface AcceptedInvitations {
  readonly person_id: string;
  readonly invitations: readonly { readonly invitation_id: string; readonly invited_by: string; readonly created_at: string }[];
}

/**
 * Colaboradores ativos que entraram por convite, com todos os convites enviados ao e-mail deles: reenviar
 * cria outro convite, e o workforce guarda o primeiro (spec 007). Só identificadores.
 */
export async function listAcceptedInvitations(db: Kysely<IdentityDb>, tenantId: string): Promise<{ items: AcceptedInvitations[] }> {
  const rows = await db
    .selectFrom('identity_invitation as sent')
    .innerJoin('identity_staff_account as a', 'a.email_hmac', 'sent.email_hmac')
    .innerJoin('identity_tenant_membership as m', (j) => j.onRef('m.person_id', '=', 'a.person_id').onRef('m.tenant_id', '=', 'sent.tenant_id').onRef('m.role', '=', 'sent.role'))
    .select(['a.person_id', 'sent.invitation_id', 'sent.invited_by', 'sent.created_at'])
    .where('sent.tenant_id', '=', uuidToBin(tenantId))
    .where('sent.role', '=', 'professional')
    .where('m.state', '=', 'active')
    .orderBy('sent.created_at')
    .execute();
  const people = new Map<string, AcceptedInvitations['invitations'][number][]>();
  for (const r of rows) {
    const invitations = people.get(binToUuid(r.person_id)) ?? [];
    invitations.push({ invitation_id: binToUuid(r.invitation_id), invited_by: binToUuid(r.invited_by), created_at: r.created_at.toISOString() });
    people.set(binToUuid(r.person_id), invitations);
  }
  return { items: [...people].map(([person_id, invitations]) => ({ person_id, invitations })) };
}

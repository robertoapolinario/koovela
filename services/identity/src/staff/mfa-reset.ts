import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityDb } from '../db.ts';
import { publish } from '../events.ts';
import { markRevoked, revokeSessionsIn, type RevocationList } from '../sessions/revoke.ts';
import { recordIdentityAudit, type IdentityAudit } from '../audit.ts';

/**
 * Recuperação do segundo fator sem os códigos (spec 003, T087; REQ-IDN-027): feita pelo suporte ou
 * pelo SRE depois de confirmar a identidade fora da plataforma (runbook
 * `docs/ops/runbooks/recuperacao-segundo-fator.md`). Apaga TOTP, passkeys e códigos de recuperação e
 * derruba as sessões da conta; na próxima entrada a pessoa cadastra o segundo fator de novo. A ação é
 * `audit_category` na matriz, então o gateway grava o registro privilegiado com a justificativa.
 */
export async function resetSecondFactor(deps: { readonly db: Kysely<IdentityDb>; readonly revoked: RevocationList; readonly now?: () => Date }, input: { readonly accountId: string; readonly actorAccountId: string; readonly audit?: IdentityAudit | undefined }): Promise<void> {
  const now = deps.now?.() ?? new Date();
  if (!/^[0-9a-f-]{36}$/i.test(input.accountId)) throw new AppError('platform.not_found', 404);
  if (input.accountId === input.actorAccountId) throw new AppError('authz.forbidden', 403);
  const actor = await deps.db.selectFrom('identity_platform_admin_profile').select(['profile', 'state']).where('account_id', '=', uuidToBin(input.actorAccountId)).executeTakeFirst();
  if (!actor || actor.state !== 'active' || !['support', 'sre'].includes(actor.profile)) throw new AppError('authz.forbidden', 403);
  const revoked = await deps.db.transaction().execute(async (trx) => {
    await recordIdentityAudit(trx, input.audit, { action: 'staff.mfa.reset', target: { type: 'staff_account', id: input.accountId }, profile: actor.profile === 'sre' ? 'sre' : 'support' });
    const id = uuidToBin(input.accountId);
    const a = await trx.selectFrom('identity_staff_account').select('state').where('account_id', '=', id).forUpdate().executeTakeFirst();
    if (!a || a.state !== 'active') throw new AppError('platform.not_found', 404);
    await trx.updateTable('identity_staff_account').set({ mfa_totp_secret: null, mfa_totp_last_step: null, mfa_enrolled_at: null, failed_logins: 0, locked_until: null, updated_at: now }).where('account_id', '=', id).execute();
    await trx.deleteFrom('identity_webauthn_credential').where('account_id', '=', id).execute();
    await trx.deleteFrom('identity_recovery_code').where('account_id', '=', id).execute();
    const own = await trx.selectFrom('identity_session').select('session_id').where('subject_id', '=', id).where('revoked_at', 'is', null).execute();
    const out = await revokeSessionsIn(trx, own.map((s) => s.session_id), 'mfa_reset', { correlationId: newId(), now });
    await publish(trx, 'identity.staff.mfa_reset.v1', { account_id: input.accountId }, { correlationId: newId(), actor: { type: 'user', id: input.actorAccountId } });
    return out;
  });
  await markRevoked(deps.revoked, revoked);
}

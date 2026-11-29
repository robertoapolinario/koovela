import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin, type ActorContext } from '@koovela/platform-tenancy';
import type { IdentityDb } from '../db.ts';
import { markRevoked, revokeSessionsIn, type RevocationList } from './revoke.ts';

/**
 * Aparelhos conectados (spec 003, T081; REQ-IDN-071): sessões ativas do titular (consumidor ou conta
 * de equipe) com nome do aparelho, país e último uso, e o encerramento de uma delas. Sessão de outra
 * pessoa → 404.
 */
export async function mySessions(db: Kysely<IdentityDb>, actor: ActorContext, now = new Date()) {
  const kind = actor.kind === 'support' ? 'support' : actor.kind;
  const rows = await db
    .selectFrom('identity_session')
    .select(['session_id', 'surface', 'device_name', 'country', 'last_used_at'])
    .where('subject_kind', '=', kind)
    .where('subject_id', '=', uuidToBin(actor.subject_id))
    .where('revoked_at', 'is', null)
    .where('idle_expires_at', '>', now)
    .orderBy('last_used_at', 'desc')
    .execute();
  return rows.map((r) => ({
    session_id: binToUuid(r.session_id),
    surface: r.surface,
    device_name: r.device_name,
    country: r.country,
    last_used_at: r.last_used_at.toISOString(),
    current: binToUuid(r.session_id) === actor.session_id,
  }));
}

export async function revokeMine(deps: { readonly db: Kysely<IdentityDb>; readonly revoked: RevocationList }, actor: ActorContext, sessionId: string): Promise<void> {
  const revoked = await deps.db.transaction().execute(async (trx) => {
    const s = await trx
      .selectFrom('identity_session')
      .select('session_id')
      .where('session_id', '=', uuidToBin(sessionId))
      .where('subject_id', '=', uuidToBin(actor.subject_id))
      .where('subject_kind', '=', actor.kind)
      .executeTakeFirst();
    if (!s) throw new AppError('platform.not_found', 404);
    return revokeSessionsIn(trx, [s.session_id], 'user', { correlationId: newId() });
  });
  await markRevoked(deps.revoked, revoked);
}

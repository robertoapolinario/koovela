import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid } from '@koovela/platform-tenancy';
import type { IdentityDb } from '../db.ts';
import { IDLE_TIMEOUT_MS, idleExpiresAt } from './policy.ts';
import { markRevoked, revokeSessionsIn, type RevocationList } from './revoke.ts';
import { ACCESS_TTL_SECONDS, hashRefresh, newRefreshToken, signAccess, type SigningKey } from './tokens.ts';
import type { IssuedSession } from './issue.ts';

/**
 * Refresh rotativo (spec 003, T014; research R5; REQ-IDN-030): cada uso troca o refresh por outro da
 * mesma família e renova a inatividade. Apresentar um refresh já trocado é sinal de roubo: a família
 * inteira (a sessão) é revogada, com `identity.session.revoked.v1` motivo `reuse_detected`.
 * Refresh desconhecido, de sessão revogada ou vencida → `identity.refresh_invalid` (401).
 */
export interface RefreshDeps {
  readonly db: Kysely<IdentityDb>;
  readonly key: SigningKey;
  readonly revoked: RevocationList;
  readonly now?: () => Date;
}

const invalid = () => new AppError('identity.refresh_invalid', 401);

export async function refreshSession(deps: RefreshDeps, refreshToken: string): Promise<IssuedSession> {
  const now = deps.now?.() ?? new Date();
  const hash = hashRefresh(refreshToken);
  let reused: string[] = [];
  const result = await deps.db.transaction().execute(async (trx) => {
    const t = await trx.selectFrom('identity_refresh_token').selectAll().where('token_hash', '=', hash).forUpdate().executeTakeFirst();
    if (!t) throw invalid();
    const s = await trx.selectFrom('identity_session').selectAll().where('session_id', '=', t.session_id).forUpdate().executeTakeFirstOrThrow();
    if (t.rotated_at) {
      reused = await revokeSessionsIn(trx, [t.family_id], 'reuse_detected', { correlationId: newId(), tenantId: s.active_tenant_id ? binToUuid(s.active_tenant_id) : null, now });
      return undefined;
    }
    if (s.revoked_at || s.idle_expires_at.getTime() <= now.getTime()) throw invalid();
    // Sessão de suporte: a credencial vale só até o fim da sessão (sem renovação; REQ-IDN-060).
    if (s.subject_kind === 'support') {
      const ss = await trx.selectFrom('identity_support_session').select(['ended_at', 'expires_at']).where('support_session_id', '=', s.subject_id).executeTakeFirst();
      if (!ss || ss.ended_at || ss.expires_at.getTime() <= now.getTime()) throw invalid();
    }
    const next = newRefreshToken();
    await trx.updateTable('identity_refresh_token').set({ rotated_at: now, replaced_by: next.hash }).where('token_hash', '=', hash).execute();
    await trx.insertInto('identity_refresh_token').values({ token_hash: next.hash, session_id: t.session_id, family_id: t.family_id, issued_at: now, rotated_at: null, replaced_by: null }).execute();
    await trx.updateTable('identity_session').set({ last_used_at: now, idle_expires_at: idleExpiresAt(s.surface, now) }).where('session_id', '=', s.session_id).execute();
    const sid = binToUuid(s.session_id);
    const access = await signAccess(
      deps.key,
      {
        sub: binToUuid(s.subject_id),
        sid,
        kind: s.subject_kind,
        tid: s.active_tenant_id ? binToUuid(s.active_tenant_id) : undefined,
        ss_id: s.subject_kind === 'support' ? binToUuid(s.subject_id) : undefined,
        auth_time: Math.floor(s.auth_time.getTime() / 1000),
      },
      { now },
    );
    return {
      session_id: sid,
      access_token: access,
      refresh_token: next.token,
      expires_in: ACCESS_TTL_SECONDS,
      kind: s.subject_kind,
      refresh_expires_in: IDLE_TIMEOUT_MS[s.surface] / 1000,
      active_tenant_id: s.active_tenant_id ? binToUuid(s.active_tenant_id) : null,
    };
  });
  if (!result) {
    // Fora da transação (já gravada): a revogação vale no gateway na próxima requisição.
    await markRevoked(deps.revoked, reused);
    throw new AppError('identity.refresh_reused', 401);
  }
  return result;
}

import type { Kysely, Transaction } from 'kysely';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityDb } from '../db.ts';
import { publish } from '../events.ts';
import { ACCESS_TTL_SECONDS } from './tokens.ts';
import { recordSessionsRevoked } from '../metrics.ts';

/**
 * Revogação de sessões (spec 003, T014; research R5; REQ-IDN-032): marca a sessão como revogada,
 * publica `identity.session.revoked.v1` e grava `sess:revoked:{sid}` no Redis com TTL igual ao do
 * access token, que o gateway consulta a cada requisição: a sessão cai em até 1 minuto.
 */
export type RevokeReason = 'user' | 'owner' | 'role_removed' | 'account_deactivated' | 'reuse_detected' | 'account_deleted' | 'mfa_reset';

/** O mínimo do Redis que a revogação usa (ioredis). */
export interface RevocationList {
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
  exists(key: string): Promise<number>;
}

export const revokedKey = (sid: string): string => `sess:revoked:${sid}`;

export async function markRevoked(list: RevocationList, sessionIds: readonly string[]): Promise<void> {
  for (const sid of sessionIds) await list.set(revokedKey(sid), '1', 'EX', ACCESS_TTL_SECONDS);
}

/** Revoga as sessões dentro de uma transação já aberta; devolve as que estavam ativas. */
export async function revokeSessionsIn(
  trx: Transaction<IdentityDb>,
  sessionIds: readonly Buffer[],
  reason: RevokeReason,
  opts: { readonly correlationId: string; readonly tenantId?: string | null; readonly now?: Date },
): Promise<string[]> {
  if (sessionIds.length === 0) return [];
  const active = await trx.selectFrom('identity_session').select('session_id').where('session_id', 'in', [...sessionIds]).where('revoked_at', 'is', null).execute();
  if (active.length === 0) return [];
  const ids = active.map((s) => s.session_id);
  await trx.updateTable('identity_session').set({ revoked_at: opts.now ?? new Date(), revoked_reason: reason }).where('session_id', 'in', ids).execute();
  const out = ids.map(binToUuid);
  recordSessionsRevoked(reason, out.length);
  await publish(trx, 'identity.session.revoked.v1', { session_ids: out, reason }, { correlationId: opts.correlationId, tenantId: opts.tenantId ?? null });
  return out;
}

export interface RevokeDeps {
  readonly db: Kysely<IdentityDb>;
  readonly revoked: RevocationList;
}

export async function revokeSessions(deps: RevokeDeps, sessionIds: readonly string[], reason: RevokeReason, opts: { readonly correlationId: string; readonly tenantId?: string | null }): Promise<string[]> {
  const out = await deps.db.transaction().execute((trx) => revokeSessionsIn(trx, sessionIds.map(uuidToBin), reason, opts));
  await markRevoked(deps.revoked, out);
  return out;
}

/** Todas as sessões ativas de um titular (ex.: desativação da conta). */
export async function activeSessionsOf(db: Kysely<IdentityDb> | Transaction<IdentityDb>, kind: IdentityDb['identity_session']['subject_kind'], subjectId: Buffer): Promise<Buffer[]> {
  return (await db.selectFrom('identity_session').select('session_id').where('subject_kind', '=', kind).where('subject_id', '=', subjectId).where('revoked_at', 'is', null).execute()).map((s) => s.session_id);
}

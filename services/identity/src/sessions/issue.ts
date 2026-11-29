import type { Kysely, Transaction } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityDb, SubjectKind, Surface } from '../db.ts';
import { IDLE_TIMEOUT_MS, idleExpiresAt } from './policy.ts';
import { ACCESS_TTL_SECONDS, newRefreshToken, signAccess, type SigningKey } from './tokens.ts';

/**
 * Emissão de sessão (spec 003, T014): uma linha em `identity_session`, o primeiro refresh token da
 * família (família = sessão) e o access token. O refresh só existe em claro na resposta.
 */
export interface IssueInput {
  readonly subjectKind: SubjectKind;
  readonly subjectId: string;
  readonly surface: Surface;
  readonly activeTenantId?: string | undefined;
  readonly supportSessionId?: string | undefined;
  readonly deviceName?: string | undefined;
  readonly country?: string | undefined;
  /** Instante do segundo fator (equipe e Gestão). */
  readonly mfaAt?: Date | undefined;
  /** Última autenticação (troca de tenant mantém a anterior). Padrão: agora. */
  readonly authTime?: Date | undefined;
  readonly now?: Date | undefined;
}

export interface IssuedSession {
  readonly session_id: string;
  readonly access_token: string;
  readonly refresh_token: string;
  readonly expires_in: number;
  readonly kind: SubjectKind;
  /** Segundos até o refresh vencer por inatividade (cookie da web). */
  readonly refresh_expires_in: number;
  readonly active_tenant_id: string | null;
}

export async function issueSessionIn(trx: Transaction<IdentityDb> | Kysely<IdentityDb>, key: SigningKey, input: IssueInput): Promise<IssuedSession> {
  const now = input.now ?? new Date();
  const sessionId = newId();
  const refresh = newRefreshToken();
  await trx
    .insertInto('identity_session')
    .values({
      session_id: uuidToBin(sessionId),
      subject_kind: input.subjectKind,
      subject_id: uuidToBin(input.subjectId),
      active_tenant_id: input.activeTenantId ? uuidToBin(input.activeTenantId) : null,
      surface: input.surface,
      device_name: input.deviceName?.slice(0, 64) ?? null,
      country: input.country && /^[A-Z]{2}$/.test(input.country) ? input.country : null,
      auth_time: input.authTime ?? now,
      mfa_at: input.mfaAt ?? null,
      last_used_at: now,
      idle_expires_at: idleExpiresAt(input.surface, now),
      revoked_at: null,
      revoked_reason: null,
    })
    .execute();
  await trx.insertInto('identity_refresh_token').values({ token_hash: refresh.hash, session_id: uuidToBin(sessionId), family_id: uuidToBin(sessionId), issued_at: now, rotated_at: null, replaced_by: null }).execute();
  const access = await signAccess(
    key,
    { sub: input.subjectId, sid: sessionId, kind: input.subjectKind, tid: input.activeTenantId, ss_id: input.supportSessionId, auth_time: Math.floor((input.authTime ?? now).getTime() / 1000) },
    { now },
  );
  return {
    session_id: sessionId,
    access_token: access,
    refresh_token: refresh.token,
    expires_in: ACCESS_TTL_SECONDS,
    kind: input.subjectKind,
    refresh_expires_in: IDLE_TIMEOUT_MS[input.surface] / 1000,
    active_tenant_id: input.activeTenantId ?? null,
  };
}

export const issueSession = (db: Kysely<IdentityDb>, key: SigningKey, input: IssueInput): Promise<IssuedSession> => db.transaction().execute((trx) => issueSessionIn(trx, key, input));

import { createHash } from 'node:crypto';
import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';
import { publish } from '../events.ts';
import { issueChallengeIn, verifyChallengeIn } from '../otp/challenge.ts';
import { checkAndRecord, type LimitDeps } from '../otp/rate-limit.ts';
import { markRevoked, revokeSessionsIn, type RevocationList } from '../sessions/revoke.ts';

/**
 * Exclusão da conta do consumidor (spec 003, T080; research R11; REQ-IDN-070; data-model.md
 * `erasure_request.*`): confirmada por OTP (`purpose = account_deletion`) no próprio celular. Na
 * confirmação, na mesma transação: `state = deactivated`, todas as sessões revogadas, uma linha em
 * `erasure_request` para a spec 022 e o evento `identity.consumer.deactivated.v1`. O celular e o CPF
 * ficam livres para uma conta nova (o HMAC vira uma marca da conta antiga), e os dados cifrados ficam
 * para a eliminação da 022. Com agendamentos futuros, a pessoa é avisada e precisa confirmar.
 */
export interface FutureAppointments {
  /** Agendamentos futuros do consumidor (projeção da spec 009; nesta spec, stub que devolve 0). */
  count(consumerId: string): Promise<number>;
}
export const noFutureAppointments: FutureAppointments = { count: async () => 0 };

export interface DeletionDeps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
  readonly revoked: RevocationList;
  readonly appointments?: FutureAppointments;
  readonly now?: () => Date;
}

const tombstone = (consumerId: string, kind: string) => createHash('sha256').update(`deleted:${kind}:${consumerId}`).digest();

async function activeConsumer(db: Kysely<IdentityDb>, consumerId: string) {
  const c = await db.selectFrom('identity_consumer').selectAll().where('consumer_id', '=', uuidToBin(consumerId)).executeTakeFirst();
  if (!c || c.state !== 'active') throw new AppError('identity.token_invalid', 401);
  return c;
}

/** Pede o código de confirmação para o próprio celular da conta. */
export async function requestDeletionOtp(deps: DeletionDeps & { readonly limits?: LimitDeps }, consumerId: string, ipTrunc: string, ip = ipTrunc): Promise<{ challenge_id: string; resend_after_seconds: number }> {
  const c = await activeConsumer(deps.db, consumerId);
  const phone = deps.crypto.open('identity_consumer.phone', c.phone);
  // Mesmos limites do OTP de entrada (REQ-IDN-011), sem Turnstile: a pessoa já está autenticada.
  if (deps.limits) await checkAndRecord({ ...deps.limits, turnstile: async () => true }, { phoneKey: c.phone_hmac.toString('hex'), prefix: phone.slice(3, 9), ip, turnstileToken: 'autenticado' });
  const r = await deps.db.transaction().execute((trx) => issueChallengeIn(trx, deps.crypto, { phone, purpose: 'account_deletion', ipTrunc, now: deps.now?.() }));
  return { challenge_id: r.challengeId, resend_after_seconds: 60 };
}

export async function deleteAccount(
  deps: DeletionDeps,
  input: { readonly consumerId: string; readonly challengeId: string; readonly code: string; readonly acknowledgeFutureAppointments?: boolean | undefined; readonly channel: 'app' | 'web' },
): Promise<{ request_id: string }> {
  const now = deps.now?.() ?? new Date();
  const c = await activeConsumer(deps.db, input.consumerId);
  const future = await (deps.appointments ?? noFutureAppointments).count(input.consumerId);
  if (future > 0 && !input.acknowledgeFutureAppointments) throw new AppError('identity.future_appointments', 409, { vars: { count: future } });
  const r = await deps.db.transaction().execute(async (trx) => {
    const v = await verifyChallengeIn(trx, deps.crypto, { challengeId: input.challengeId, code: input.code, purpose: 'account_deletion', now });
    if (v instanceof AppError) return v;
    if (!v.phoneHmac.equals(c.phone_hmac)) return new AppError('identity.otp_invalid', 400);
    await trx
      .updateTable('identity_consumer')
      .set({ state: 'deactivated', phone_hmac: tombstone(input.consumerId, 'phone'), cpf_hmac: null, email_hmac: null, updated_at: now })
      .where('consumer_id', '=', c.consumer_id)
      .execute();
    const sessions = await trx.selectFrom('identity_session').select('session_id').where('subject_kind', '=', 'consumer').where('subject_id', '=', c.consumer_id).where('revoked_at', 'is', null).execute();
    const revoked = await revokeSessionsIn(trx, sessions.map((s) => s.session_id), 'account_deleted', { correlationId: newId(), now });
    const requestId = newId();
    await trx.insertInto('identity_erasure_request').values({ request_id: uuidToBin(requestId), consumer_id: c.consumer_id, requested_at: now, state: 'registered', channel: input.channel }).execute();
    await publish(trx, 'identity.consumer.deactivated.v1', { consumer_id: binToUuid(c.consumer_id), erasure_request_id: requestId }, { correlationId: newId() });
    return { requestId, revoked };
  });
  if (r instanceof AppError) throw r;
  await markRevoked(deps.revoked, r.revoked);
  return { request_id: r.requestId };
}

import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { uuidToBin } from '@koovela/platform-tenancy';
import { maskPhone } from '../consumer/stage2.ts';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';
import { issueChallengeIn, OTP_TTL_MS, verifyChallengeIn } from './challenge.ts';
import { checkAndRecord, type LimitDeps } from './rate-limit.ts';
import { truncateIp } from './request.ts';

export interface ManageOtpDeps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
  readonly limits?: LimitDeps | undefined;
  readonly now?: (() => Date) | undefined;
}

async function consumerRow(db: Kysely<IdentityDb>, consumerId: string) {
  const row = await db
    .selectFrom('identity_consumer')
    .select(['consumer_id', 'phone', 'phone_hmac'])
    .where('consumer_id', '=', uuidToBin(consumerId))
    .where('state', 'in', ['pre_registered', 'active'])
    .executeTakeFirst();
  if (!row) throw new AppError('platform.not_found', 404);
  return row;
}

/**
 * Emite código OTP com propósito exclusivo `appointment_manage` para ações sensíveis no link de gestão
 * (remarcar/cancelar agendamento, spec 011 REQ-NOT-022). Mantém os limites de envio existentes e nunca
 * devolve o celular em claro nem o código.
 */
export async function issueAppointmentManageOtp(
  deps: ManageOtpDeps,
  input: { readonly consumerId: string; readonly ip: string },
): Promise<{ challenge_id: string; phone_masked: string; expires_at: string }> {
  const now = deps.now?.() ?? new Date();
  const c = await consumerRow(deps.db, input.consumerId);
  const phone = deps.crypto.open('identity_consumer.phone', c.phone);
  if (deps.limits) {
    await checkAndRecord(
      { ...deps.limits, turnstile: async () => true },
      { phoneKey: c.phone_hmac.toString('hex'), prefix: phone.slice(3, 9), ip: input.ip, turnstileToken: 'manage-link' },
    );
  }
  const { challengeId } = await deps.db.transaction().execute((trx) =>
    issueChallengeIn(trx, deps.crypto, { phone, purpose: 'appointment_manage', ipTrunc: truncateIp(input.ip), now }),
  );
  return {
    challenge_id: challengeId,
    phone_masked: maskPhone(phone),
    expires_at: new Date(now.getTime() + OTP_TTL_MS).toISOString(),
  };
}

/**
 * Confere o código digitado no link de gestão apenas contra desafios de propósito `appointment_manage`
 * pertencentes ao consumidor alvo. Um código de `care_consent` ou outro propósito é sempre recusado.
 */
export async function verifyAppointmentManageOtp(
  deps: ManageOtpDeps,
  input: { readonly challengeId: string; readonly consumerId: string; readonly code: string },
): Promise<{ verified: true }> {
  const now = deps.now?.() ?? new Date();
  const c = await consumerRow(deps.db, input.consumerId);
  const res = await deps.db.transaction().execute(async (trx) => {
    if (!/^[0-9a-f-]{36}$/i.test(input.challengeId)) return new AppError('identity.otp_invalid', 400);
    const ch = await trx
      .selectFrom('identity_otp_challenge')
      .select('phone_hmac')
      .where('challenge_id', '=', uuidToBin(input.challengeId))
      .executeTakeFirst();
    if (!ch || !ch.phone_hmac.equals(c.phone_hmac)) return new AppError('identity.otp_invalid', 400);
    const v = await verifyChallengeIn(trx, deps.crypto, {
      challengeId: input.challengeId,
      code: input.code,
      purpose: 'appointment_manage',
      now,
    });
    if (v instanceof AppError) return v;
    return { verified: true as const };
  });
  if (res instanceof AppError) throw res;
  return res;
}

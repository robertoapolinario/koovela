import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { uuidToBin } from '@koovela/platform-tenancy';
import { maskPhone } from '../consumer/stage2.ts';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';
import { issueChallengeIn, OTP_TTL_MS, verifyChallengeIn } from './challenge.ts';
import { checkAndRecord, type LimitDeps } from './rate-limit.ts';
import { truncateIp } from './request.ts';

export interface CareOtpDeps {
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
 * Emite código OTP para o celular do consumidor no fluxo de consentimento no balcão (spec 020).
 * Respeita os limites de envio existentes e nunca devolve o celular em claro nem o código.
 */
export async function issueCareConsentOtp(deps: CareOtpDeps, input: { readonly consumerId: string; readonly ip: string }): Promise<{ challenge_id: string; phone_masked: string; expires_at: string }> {
  const now = deps.now?.() ?? new Date();
  const c = await consumerRow(deps.db, input.consumerId);
  const phone = deps.crypto.open('identity_consumer.phone', c.phone);
  if (deps.limits) {
    await checkAndRecord({ ...deps.limits, turnstile: async () => true }, { phoneKey: c.phone_hmac.toString('hex'), prefix: phone.slice(3, 9), ip: input.ip, turnstileToken: 'balcao' });
  }
  const { challengeId } = await deps.db.transaction().execute((trx) =>
    issueChallengeIn(trx, deps.crypto, { phone, purpose: 'care_consent', ipTrunc: truncateIp(input.ip), now }),
  );
  return {
    challenge_id: challengeId,
    phone_masked: maskPhone(phone),
    expires_at: new Date(now.getTime() + OTP_TTL_MS).toISOString(),
  };
}

/**
 * Confere o código digitado no balcão contra o desafio e o celular do consumidor alvo.
 * A tentativa errada fica gravada mesmo em caso de recusa.
 */
export async function verifyCareConsentOtp(deps: CareOtpDeps, input: { readonly challengeId: string; readonly consumerId: string; readonly code: string }): Promise<{ verified: true }> {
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
    const v = await verifyChallengeIn(trx, deps.crypto, { challengeId: input.challengeId, code: input.code, purpose: 'care_consent', now });
    if (v instanceof AppError) return v;
    return { verified: true as const };
  });
  if (res instanceof AppError) throw res;
  return res;
}

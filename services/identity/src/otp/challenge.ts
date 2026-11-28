import { randomInt, timingSafeEqual } from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb, OtpPurpose } from '../db.ts';
import { DOMAIN } from '../domain.ts';

/**
 * Desafio OTP (spec 003, T026; research R2; REQ-IDN-010; data-model.md `otp_challenge.*`): código de
 * 6 dígitos de gerador criptográfico, guardado só como HMAC (amarrado ao desafio), 5 min, até 5
 * tentativas, uso único. O celular nunca fica em claro: o desafio guarda o HMAC e o envio vai pela
 * fila `identity.otp.send` com celular e código cifrados. Qualquer falha de verificação responde o
 * mesmo `identity.otp_invalid`, sem dizer se o desafio existe, venceu ou se esgotou.
 */
export const OTP_TTL_MS = 5 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_EXCHANGE = 'identity.otp';
export const OTP_SEND_EVENT = 'identity.otp.send_requested.v1';
/** Contextos (AAD) da cifra do envio. */
export const OTP_PHONE_AAD = 'identity.otp.phone';
export const OTP_CODE_AAD = 'identity.otp.code';

export interface ChallengeDeps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
}

const codeHmac = (crypto: IdentityCrypto, challengeId: string, code: string) => crypto.hash('otp', `${challengeId}:${code}`);
const invalid = () => new AppError('identity.otp_invalid', 400);

export interface IssueChallengeInput {
  /** E.164 já normalizado. */
  readonly phone: string;
  readonly purpose: OtpPurpose;
  readonly ipTrunc: string;
  readonly pendingName?: string | undefined;
  readonly now?: Date | undefined;
}

export async function issueChallengeIn(trx: Transaction<IdentityDb>, crypto: IdentityCrypto, input: IssueChallengeInput): Promise<{ challengeId: string; code: string }> {
  const now = input.now ?? new Date();
  const challengeId = newId();
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await trx
    .insertInto('identity_otp_challenge')
    .values({
      challenge_id: uuidToBin(challengeId),
      phone_hmac: crypto.hash('phone', input.phone),
      phone: crypto.seal('identity_otp_challenge.phone', input.phone),
      purpose: input.purpose,
      code_hmac: codeHmac(crypto, challengeId, code),
      expires_at: new Date(now.getTime() + OTP_TTL_MS),
      state: 'issued',
      pending_name: input.pendingName ? crypto.seal('identity_otp_challenge.pending_name', input.pendingName) : null,
      ip_trunc: input.ipTrunc,
      created_at: now,
    })
    .execute();
  const env = createEnvelope({
    event_type: OTP_SEND_EVENT,
    data: { challenge_id: challengeId, phone_ciphertext: crypto.seal(OTP_PHONE_AAD, input.phone), code_ciphertext: crypto.seal(OTP_CODE_AAD, code) },
    correlation_id: challengeId,
    actor: { type: 'system', id: DOMAIN },
    tenant_id: null,
  });
  await enqueue(trx, DOMAIN, OTP_EXCHANGE, env);
  return { challengeId, code };
}

export const issueChallenge = (deps: ChallengeDeps, input: IssueChallengeInput) => deps.db.transaction().execute((trx) => issueChallengeIn(trx, deps.crypto, input));

export interface VerifiedChallenge {
  readonly phoneHmac: Buffer;
  /** E.164, decifrado do desafio. */
  readonly phone: string;
  readonly pendingName: string | null;
}

export async function verifyChallengeIn(
  trx: Transaction<IdentityDb>,
  crypto: IdentityCrypto,
  input: { readonly challengeId: string; readonly code: string; readonly purpose: OtpPurpose; readonly now?: Date },
): Promise<VerifiedChallenge | AppError> {
  const now = input.now ?? new Date();
  if (!/^[0-9a-f-]{36}$/i.test(input.challengeId) || !/^\d{6}$/.test(input.code)) return invalid();
  const id = uuidToBin(input.challengeId);
  const c = await trx.selectFrom('identity_otp_challenge').selectAll().where('challenge_id', '=', id).forUpdate().executeTakeFirst();
  if (!c || c.state !== 'issued' || c.purpose !== input.purpose) return invalid();
  if (c.expires_at.getTime() <= now.getTime()) {
    await trx.updateTable('identity_otp_challenge').set({ state: 'expired' }).where('challenge_id', '=', id).execute();
    return invalid();
  }
  const ok = timingSafeEqual(codeHmac(crypto, input.challengeId, input.code), c.code_hmac);
  if (!ok) {
    const attempts = Number(c.attempts) + 1;
    await trx.updateTable('identity_otp_challenge').set({ attempts, ...(attempts >= OTP_MAX_ATTEMPTS ? { state: 'exhausted' as const } : {}) }).where('challenge_id', '=', id).execute();
    return invalid();
  }
  await trx.updateTable('identity_otp_challenge').set({ state: 'verified', pending_name: null }).where('challenge_id', '=', id).execute();
  return { phoneHmac: c.phone_hmac, phone: crypto.open('identity_otp_challenge.phone', c.phone), pendingName: c.pending_name ? crypto.open('identity_otp_challenge.pending_name', c.pending_name) : null };
}

/**
 * Verifica numa transação própria. A tentativa errada fica gravada mesmo com a recusa (por isso o erro
 * volta como valor de dentro da transação e só é lançado depois do commit).
 */
export async function verifyChallenge(deps: ChallengeDeps, input: { readonly challengeId: string; readonly code: string; readonly purpose: OtpPurpose; readonly now?: Date }): Promise<VerifiedChallenge> {
  const r = await deps.db.transaction().execute((trx) => verifyChallengeIn(trx, deps.crypto, input));
  if (r instanceof AppError) throw r;
  return r;
}

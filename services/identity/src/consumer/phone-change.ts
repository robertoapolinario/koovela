import type { Kysely } from 'kysely';
import { normalizePhone } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';
import { publish } from '../events.ts';
import { issueChallengeIn, verifyChallengeIn } from '../otp/challenge.ts';
import { checkAndRecord, type LimitDeps } from '../otp/rate-limit.ts';

/**
 * Troca de número do consumidor (spec 003, T080; research R11; REQ-IDN-072, SC-009): código no número
 * novo sempre; e, para provar que a conta é da pessoa, código no número antigo OU e-mail confirmado +
 * data de nascimento. Sem nenhum dos dois, só pelo suporte. Publica `identity.consumer.phone_changed.v1`
 * (só identificadores) para a spec 011 refazer os destinos dos avisos.
 *
 * Celular reciclado: na entrada (stage1.ts), conta com etapa 2 e mais de 180 dias sem acesso pede
 * também a data de nascimento (`needsBirthDate`).
 */
export const RECYCLED_AFTER_MS = 180 * 24 * 3_600_000;

export interface PhoneChangeDeps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
  readonly now?: () => Date;
}

async function consumer(db: Kysely<IdentityDb>, consumerId: string) {
  const c = await db.selectFrom('identity_consumer').selectAll().where('consumer_id', '=', uuidToBin(consumerId)).executeTakeFirst();
  if (!c || c.state !== 'active') throw new AppError('identity.token_invalid', 401);
  return c;
}

export async function startPhoneChange(deps: PhoneChangeDeps & { readonly limits?: LimitDeps }, input: { readonly consumerId: string; readonly newPhone: string; readonly ipTrunc: string; readonly ip?: string }): Promise<{ old_challenge_id: string; new_challenge_id: string; resend_after_seconds: number }> {
  const now = deps.now?.() ?? new Date();
  const c = await consumer(deps.db, input.consumerId);
  const phone = normalizePhone(input.newPhone);
  if (!phone) throw new AppError('identity.phone_invalid', 400);
  if (deps.crypto.hash('phone', phone).equals(c.phone_hmac)) throw new AppError('identity.phone_unchanged', 422);
  const oldPhone = deps.crypto.open('identity_consumer.phone', c.phone);
  if (deps.limits) await checkAndRecord({ ...deps.limits, turnstile: async () => true }, { phoneKey: deps.crypto.hash('phone', phone).toString('hex'), prefix: phone.slice(3, 9), ip: input.ip ?? input.ipTrunc, turnstileToken: 'autenticado' });
  return deps.db.transaction().execute(async (trx) => {
    const oldC = await issueChallengeIn(trx, deps.crypto, { phone: oldPhone, purpose: 'phone_change_old', ipTrunc: input.ipTrunc, now });
    const newC = await issueChallengeIn(trx, deps.crypto, { phone, purpose: 'phone_change_new', ipTrunc: input.ipTrunc, now });
    return { old_challenge_id: oldC.challengeId, new_challenge_id: newC.challengeId, resend_after_seconds: 60 };
  });
}

export async function confirmPhoneChange(
  deps: PhoneChangeDeps,
  input: {
    readonly consumerId: string;
    readonly newChallengeId: string;
    readonly newCode: string;
    readonly oldChallengeId?: string | undefined;
    readonly oldCode?: string | undefined;
    readonly birthDate?: string | undefined;
  },
): Promise<void> {
  const now = deps.now?.() ?? new Date();
  const c = await consumer(deps.db, input.consumerId);
  const r = await deps.db.transaction().execute(async (trx) => {
    const fresh = await verifyChallengeIn(trx, deps.crypto, { challengeId: input.newChallengeId, code: input.newCode, purpose: 'phone_change_new', now });
    if (fresh instanceof AppError) return fresh;
    // Prova de posse da conta: OTP no número antigo, ou e-mail confirmado + data de nascimento.
    let proven = false;
    if (input.oldChallengeId && input.oldCode) {
      const old = await verifyChallengeIn(trx, deps.crypto, { challengeId: input.oldChallengeId, code: input.oldCode, purpose: 'phone_change_old', now });
      if (old instanceof AppError) return old;
      proven = old.phoneHmac.equals(c.phone_hmac);
    } else if (input.birthDate && c.email_verified_at && c.birth_date) {
      proven = deps.crypto.open('identity_consumer.birth_date', c.birth_date) === input.birthDate;
    }
    if (!proven) return new AppError('identity.phone_change_unverified', 422);
    const taken = await trx.selectFrom('identity_consumer').select('consumer_id').where('phone_hmac', '=', fresh.phoneHmac).executeTakeFirst();
    if (taken) return new AppError('identity.phone_taken', 409);
    await trx
      .updateTable('identity_consumer')
      .set({ phone: deps.crypto.seal('identity_consumer.phone', fresh.phone), phone_hmac: fresh.phoneHmac, updated_at: now })
      .where('consumer_id', '=', c.consumer_id)
      .execute();
    await publish(trx, 'identity.consumer.phone_changed.v1', { consumer_id: binToUuid(c.consumer_id) }, { correlationId: newId() });
    return undefined;
  });
  if (r instanceof AppError) throw r;
}

/** Celular reciclado: etapa 2 e sem acesso há mais de 180 dias → pede a data de nascimento. */
export function needsBirthDate(c: { readonly profile_stage: number; readonly last_seen_at: Date | null; readonly birth_date: string | null }, now: Date): boolean {
  return Number(c.profile_stage) === 2 && Boolean(c.birth_date) && (!c.last_seen_at || now.getTime() - c.last_seen_at.getTime() > RECYCLED_AFTER_MS);
}

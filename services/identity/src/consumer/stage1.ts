import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb, Surface } from '../db.ts';
import { publish } from '../events.ts';
import { verifyChallengeIn } from '../otp/challenge.ts';
import { needsBirthDate } from './phone-change.ts';
import { issueSessionIn, type IssuedSession } from '../sessions/issue.ts';
import { markAppFirstSeenIn } from '../sessions/app-first-seen.ts';
import type { SigningKey } from '../sessions/tokens.ts';

/**
 * Etapa 1 do consumidor (spec 003, T029; REQ-IDN-001/002; data-model.md `consumer.profile_stage`,
 * `consumer.state`): a confirmação do OTP decide, na mesma transação, entre
 *   - celular novo → cria o consumidor (`active`, etapa 1) com o nome informado no pedido;
 *   - celular com pré-cadastro da equipe (`pre_registered`, spec 009) → assume essa conta (vira
 *     `active`, mantém o `consumer_id` e os agendamentos); o nome informado pela pessoa prevalece;
 *   - celular de conta ativa → entra;
 * e emite a sessão `consumer_app` ou `consumer_web`. Conta desativada não abre (o número fica
 * liberado na exclusão: US8).
 */
export interface Stage1Deps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
  readonly key: SigningKey;
}

export interface VerifyOtpInput {
  readonly challengeId: string;
  readonly code: string;
  readonly surface: Extract<Surface, 'consumer_app' | 'consumer_web'>;
  readonly deviceName?: string | undefined;
  readonly country?: string | undefined;
  /** Só quando a confirmação pede (celular reciclado; REQ-IDN-072). AAAA-MM-DD. */
  readonly birthDate?: string | undefined;
  readonly now?: Date | undefined;
}

export interface ConsumerAuthResult extends IssuedSession {
  readonly kind: 'consumer';
  readonly consumer_id: string;
  readonly profile_stage: 1 | 2;
  readonly access_expires_at: string;
  readonly created: boolean;
}

export async function verifyOtpAndSignIn(deps: Stage1Deps, input: VerifyOtpInput): Promise<ConsumerAuthResult> {
  const now = input.now ?? new Date();
  const r = await deps.db.transaction().execute(async (trx) => {
    const v = await verifyChallengeIn(trx, deps.crypto, { challengeId: input.challengeId, code: input.code, purpose: 'login', now });
    if (v instanceof AppError) return v;
    const existing = await trx.selectFrom('identity_consumer').select(['consumer_id', 'state', 'profile_stage', 'last_seen_at', 'birth_date']).where('phone_hmac', '=', v.phoneHmac).forUpdate().executeTakeFirst();
    let consumerId: string;
    let created = false;
    let stage: 1 | 2 = 1;
    const correlationId = newId();
    if (!existing) {
      consumerId = newId();
      created = true;
      await trx
        .insertInto('identity_consumer')
        .values({
          consumer_id: uuidToBin(consumerId),
          name: deps.crypto.seal('identity_consumer.name', v.pendingName ?? ''),
          phone: deps.crypto.seal('identity_consumer.phone', v.phone),
          phone_hmac: v.phoneHmac,
          state: 'active',
          last_seen_at: now,
        })
        .execute();
      await publish(trx, 'identity.consumer.registered.v1', { consumer_id: consumerId, profile_stage: 1, via_slug: null }, { correlationId });
    } else if (existing.state === 'pre_registered') {
      consumerId = binToUuid(existing.consumer_id);
      created = true;
      await trx
        .updateTable('identity_consumer')
        .set({ state: 'active', last_seen_at: now, updated_at: now, ...(v.pendingName ? { name: deps.crypto.seal('identity_consumer.name', v.pendingName) } : {}) })
        .where('consumer_id', '=', existing.consumer_id)
        .execute();
      await publish(trx, 'identity.consumer.registered.v1', { consumer_id: consumerId, profile_stage: Number(existing.profile_stage), via_slug: null }, { correlationId });
      stage = Number(existing.profile_stage) as 1 | 2;
    } else if (existing.state === 'active') {
      // Celular reciclado (REQ-IDN-072, SC-009): conta antiga com etapa 2 pede a data de nascimento.
      if (needsBirthDate(existing, now)) {
        const id = uuidToBin(input.challengeId);
        if (!input.birthDate) {
          // O código estava certo: o desafio volta a valer para a segunda tentativa, já com a data.
          await trx.updateTable('identity_otp_challenge').set({ state: 'issued' }).where('challenge_id', '=', id).execute();
          return new AppError('identity.birth_date_required', 409);
        }
        if (deps.crypto.open('identity_consumer.birth_date', existing.birth_date as string) !== input.birthDate) {
          await trx.updateTable('identity_otp_challenge').set({ state: 'exhausted' }).where('challenge_id', '=', id).execute();
          return new AppError('identity.birth_date_mismatch', 403);
        }
      }
      consumerId = binToUuid(existing.consumer_id);
      stage = Number(existing.profile_stage) as 1 | 2;
      await trx.updateTable('identity_consumer').set({ last_seen_at: now }).where('consumer_id', '=', existing.consumer_id).execute();
    } else {
      return new AppError('identity.otp_invalid', 400);
    }
    const session = await issueSessionIn(trx, deps.key, { subjectKind: 'consumer', subjectId: consumerId, surface: input.surface, deviceName: input.deviceName, country: input.country, now });
    if (input.surface === 'consumer_app') await markAppFirstSeenIn(trx, consumerId, now);
    return { ...session, kind: 'consumer' as const, consumer_id: consumerId, profile_stage: stage, access_expires_at: new Date(now.getTime() + session.expires_in * 1000).toISOString(), created };
  });
  if (r instanceof AppError) throw r;
  return r;
}

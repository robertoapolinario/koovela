import type { Kysely } from 'kysely';
import { normalizePhone } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';
import { publish } from '../events.ts';

/**
 * Pré-cadastro do consumidor pela equipe (spec 003, T091; contrato pedido pela spec 009,
 * REQ-AGE-041/042): nome e celular, sem OTP. Cria o consumidor em `pre_registered` (não autentica)
 * ou devolve o `consumer_id` já existente do mesmo `phone_hmac`, qualquer que seja o estado, sem
 * alterar nada nele nem devolver outro dado: dois tenants que pré-cadastram o mesmo celular apontam
 * para a mesma pessoa, e nenhum vê o que o outro (ou a própria pessoa) informou. A primeira
 * confirmação de OTP do mesmo celular assume a conta (stage1.ts).
 */
export interface PreRegisterInput {
  readonly name: string;
  readonly phone: string;
  readonly tenantId: string;
}

export async function preRegisterConsumer(deps: { readonly db: Kysely<IdentityDb>; readonly crypto: IdentityCrypto }, input: PreRegisterInput): Promise<{ consumer_id: string }> {
  const phone = normalizePhone(input.phone);
  if (!phone) throw new AppError('identity.phone_invalid', 400);
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new AppError('platform.validation', 400);
  const phoneHmac = deps.crypto.hash('phone', phone);
  return deps.db.transaction().execute(async (trx) => {
    const existing = await trx.selectFrom('identity_consumer').select('consumer_id').where('phone_hmac', '=', phoneHmac).forUpdate().executeTakeFirst();
    if (existing) return { consumer_id: binToUuid(existing.consumer_id) };
    const consumerId = newId();
    await trx
      .insertInto('identity_consumer')
      .values({
        consumer_id: uuidToBin(consumerId),
        name: deps.crypto.seal('identity_consumer.name', name),
        phone: deps.crypto.seal('identity_consumer.phone', phone),
        phone_hmac: phoneHmac,
        state: 'pre_registered',
        last_seen_at: null,
      })
      .execute();
    await publish(trx, 'identity.consumer.pre_registered.v1', { consumer_id: consumerId, profile_stage: 1 }, { correlationId: newId() }); // consumidor é global: tenant_id nulo no envelope (asyncapi)
    return { consumer_id: consumerId };
  });
}

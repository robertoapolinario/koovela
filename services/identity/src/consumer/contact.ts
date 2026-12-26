import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';

export interface ConsumerContact {
  readonly name: string;
  readonly phone: string;
  /** Só o e-mail confirmado: o outro pode ser de terceiro. */
  readonly email: string | null;
  readonly pre_registered: boolean;
}

/**
 * Contato do consumidor para o envio de avisos (spec 011, REQ-NOT-003), só pela API interna com a
 * credencial de serviço. Conta desativada ou em eliminação responde como inexistente: não recebe aviso.
 */
export async function getConsumerContact(deps: { readonly db: Kysely<IdentityDb>; readonly crypto: IdentityCrypto }, consumerId: string): Promise<ConsumerContact> {
  const row = await deps.db
    .selectFrom('identity_consumer')
    .select(['name', 'phone', 'email', 'email_verified_at', 'state'])
    .where('consumer_id', '=', uuidToBin(consumerId))
    .where('state', 'in', ['pre_registered', 'active'])
    .executeTakeFirst();
  if (!row) throw new AppError('platform.not_found', 404);
  return {
    name: deps.crypto.open('identity_consumer.name', row.name),
    phone: deps.crypto.open('identity_consumer.phone', row.phone),
    email: row.email && row.email_verified_at ? deps.crypto.open('identity_consumer.email', row.email) : null,
    pre_registered: row.state === 'pre_registered',
  };
}

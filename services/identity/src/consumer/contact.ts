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
  /** Só quando o tenant é informado: a mesma pessoa tem vínculo ativo na equipe dele (spec 016, REQ-AVA-040). */
  readonly tenant_staff?: boolean;
}

/**
 * Contato do consumidor para o envio de avisos (spec 011, REQ-NOT-003), só pela API interna com a
 * credencial de serviço. Conta desativada ou em eliminação responde como inexistente: não recebe aviso.
 */
export async function getConsumerContact(deps: { readonly db: Kysely<IdentityDb>; readonly crypto: IdentityCrypto }, consumerId: string, tenantId?: string): Promise<ConsumerContact> {
  const row = await deps.db
    .selectFrom('identity_consumer')
    .select(['name', 'phone', 'email', 'email_hmac', 'email_verified_at', 'state'])
    .where('consumer_id', '=', uuidToBin(consumerId))
    .where('state', 'in', ['pre_registered', 'active'])
    .executeTakeFirst();
  if (!row) throw new AppError('platform.not_found', 404);
  return {
    name: deps.crypto.open('identity_consumer.name', row.name),
    phone: deps.crypto.open('identity_consumer.phone', row.phone),
    email: row.email && row.email_verified_at ? deps.crypto.open('identity_consumer.email', row.email) : null,
    pre_registered: row.state === 'pre_registered',
    ...(tenantId ? { tenant_staff: row.email_verified_at !== null && row.email_hmac !== null && (await isTenantStaff(deps.db, tenantId, row.email_hmac)) } : {}),
  };
}

/**
 * As duas contas são distintas (celular e e-mail de equipe) e só valem como a mesma pessoa quando ela comprovou as duas:
 * aqui, o mesmo e-mail confirmado dos dois lados. Conta de equipe bloqueada por um tempo ainda é da equipe.
 */
async function isTenantStaff(db: Kysely<IdentityDb>, tenantId: string, emailHmac: Buffer): Promise<boolean> {
  const row = await db
    .selectFrom('identity_staff_account as a')
    .innerJoin('identity_tenant_membership as m', 'm.person_id', 'a.person_id')
    .select('m.membership_id')
    .where('a.email_hmac', '=', emailHmac)
    .where('a.email_verified_at', 'is not', null)
    .where('a.state', '<>', 'deactivated')
    .where('m.tenant_id', '=', uuidToBin(tenantId))
    .where('m.state', '=', 'active')
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

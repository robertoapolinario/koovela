import type { Kysely } from 'kysely';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { requestNoticeIn } from '../consumer/email-worker.ts';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';

/**
 * Aviso "sua conta está pronta" (spec 005, edge case do provisionamento lento; T024): quando o onboarding
 * seguiu em segundo plano (mais de 2 min), o `tenancy` publica `tenancy.client.onboarded.v1` com
 * `notify_owner_by_email`, e o `identity` (dono do e-mail da conta) manda o aviso pela fila de e-mail.
 */
export const onboardingReadyTopology: Topology = { exchange: 'tenancy.events', queue: 'identity.onboarding-ready', bindings: ['tenancy.client.onboarded.v1'], dlq: 'identity.onboarding-ready.dlq' };

export function onboardingReadyConsumer(deps: { readonly crypto: (db: Kysely<IdentityDb>) => Promise<IdentityCrypto> }) {
  return {
    topology: onboardingReadyTopology,
    async handle(db: Kysely<IdentityDb>, env: Envelope): Promise<string> {
      const d = env.data as { notify_owner_by_email?: boolean; owner_account_id?: string };
      if (!d.notify_owner_by_email || !d.owner_account_id) return 'ignored';
      const crypto = await deps.crypto(db);
      const acc = await db.selectFrom('identity_staff_account').select(['email']).where('account_id', '=', uuidToBin(d.owner_account_id)).executeTakeFirst();
      if (!acc) return 'ignored';
      const to = crypto.open('identity_staff_account.email', acc.email);
      await db.transaction().execute((trx) => requestNoticeIn(trx, crypto, { template: 'onboarding_ready', to }));
      return 'sent';
    },
  };
}

import type { Transaction } from 'kysely';
import { createEnvelope, enqueue, type Envelope } from '@koovela/platform-outbox';
import type { IdentityDb } from './db.ts';
import { DOMAIN } from './domain.ts';

/**
 * Eventos do `identity` (spec 003, T018; identity-events.asyncapi.yaml; REQ-IDN-081): pela outbox, na
 * mesma transação da mudança (CONST IX), para o exchange `identity.events`. Só identificadores:
 * nunca nome, celular, e-mail, CPF ou data de nascimento.
 */
export const IDENTITY_EXCHANGE = 'identity.events';

export type IdentityEventType =
  | 'identity.consumer.pre_registered.v1'
  | 'identity.consumer.registered.v1'
  | 'identity.consumer.profile_completed.v1'
  | 'identity.email.verification_requested.v1'
  | 'identity.consumer.phone_changed.v1'
  | 'identity.consumer.deactivated.v1'
  | 'identity.consumer.app_first_seen.v1'
  | 'identity.staff.invited.v1'
  | 'identity.staff.joined.v1'
  | 'identity.staff.removed.v1'
  | 'identity.staff.role_changed.v1'
  | 'identity.staff.mfa_reset.v1'
  | 'identity.staff.signed_up.v1'
  | 'identity.session.revoked.v1'
  | 'identity.support_session.opened.v1'
  | 'identity.support_session.closed.v1'
  | 'identity.platform_admin.created.v1'
  | 'identity.platform_admin.deactivated.v1';

/** Chaves que nunca entram num evento (PII). */
const FORBIDDEN = /^(name|display_name|phone|email|cpf|birth_date|code|password|token)$/i;

function assertNoPii(data: unknown, path = 'data'): void {
  if (Array.isArray(data)) data.forEach((v, i) => assertNoPii(v, `${path}[${i}]`));
  else if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data)) {
      if (FORBIDDEN.test(k)) throw new Error(`evento com dado pessoal: ${path}.${k}`);
      assertNoPii(v, `${path}.${k}`);
    }
  }
}

export interface PublishOptions {
  readonly correlationId: string;
  readonly tenantId?: string | null | undefined;
  readonly actor?: Envelope['actor'];
}

export async function publish(trx: Transaction<IdentityDb>, eventType: IdentityEventType, data: Record<string, unknown>, opts: PublishOptions): Promise<string> {
  assertNoPii(data);
  const env = createEnvelope({ event_type: eventType, data, correlation_id: opts.correlationId, actor: opts.actor ?? { type: 'system', id: DOMAIN }, tenant_id: opts.tenantId ?? null });
  await enqueue(trx, DOMAIN, IDENTITY_EXCHANGE, env);
  return env.event_id;
}

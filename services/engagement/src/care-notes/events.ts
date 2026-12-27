import type { Transaction } from 'kysely';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import { currentContext } from '@koovela/platform-tenant-context';
import type { CareConsentChannel, CareConsentState, EngagementTenantDb } from '../db.ts';
import { DOMAIN, ENGAGEMENT_EXCHANGE } from '../domain.ts';

type Trx = Transaction<EngagementTenantDb>;

export interface CareConsentEventInput {
  readonly requestId: string;
  readonly consumerId: string;
  readonly businessId: string;
  readonly state: CareConsentState;
  readonly expiresAt?: Date | null | undefined;
  readonly channel?: CareConsentChannel | null | undefined;
  readonly actor?: { readonly type: 'user' | 'system'; readonly id: string } | undefined;
}

/**
 * Publica mudança no consentimento (`engagement.care_consent.{requested,granted,refused,revoked}.v1`).
 * Nunca inclui token do link único, texto sensível, CPF ou User-Agent.
 */
export async function enqueueCareConsentChanged(trx: Trx, tenantId: string, d: CareConsentEventInput): Promise<void> {
  const eventType = `engagement.care_consent.${d.state}.v1`;
  const env = createEnvelope({
    event_type: eventType,
    tenant_id: tenantId,
    actor: d.actor ?? { type: 'system', id: 'svc-engagement' },
    correlation_id: currentContext()?.correlation_id ?? newId(),
    data: {
      request_id: d.requestId,
      consumer_id: d.consumerId,
      business_id: d.businessId,
      state: d.state,
      expires_at: d.expiresAt ? d.expiresAt.toISOString() : null,
      channel: d.channel ?? null,
    },
  });
  await enqueue(trx, DOMAIN, ENGAGEMENT_EXCHANGE, env);
}

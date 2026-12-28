import type { Transaction } from 'kysely';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import { currentContext } from '@koovela/platform-tenant-context';
import type { EngagementTenantDb } from '../../db.ts';
import { DOMAIN, ENGAGEMENT_EXCHANGE } from '../../domain.ts';

export interface CareAlertEventInput {
  readonly alertId: string;
  readonly consumerId: string;
  readonly businessId: string;
  readonly action: 'created' | 'deactivated';
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
}

/**
 * Publica mudança em alerta de cuidado (`engagement.care_alert.changed.v1`).
 * Apenas identificadores: nunca inclui o texto do alerta (REQ-ANO-012/052).
 */
export async function enqueueCareAlertChanged(trx: Transaction<EngagementTenantDb>, tenantId: string, d: CareAlertEventInput): Promise<void> {
  const env = createEnvelope({
    event_type: 'engagement.care_alert.changed.v1',
    tenant_id: tenantId,
    actor: d.actor,
    correlation_id: currentContext()?.correlation_id ?? newId(),
    data: {
      alert_id: d.alertId,
      consumer_id: d.consumerId,
      business_id: d.businessId,
      action: d.action,
    },
  });
  await enqueue(trx, DOMAIN, ENGAGEMENT_EXCHANGE, env);
}

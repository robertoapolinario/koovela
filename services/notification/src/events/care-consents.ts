import type { Envelope, Topology } from '@koovela/platform-outbox';
import { z } from 'zod';
import type { NotificationPorts } from '../clients/ports.ts';
import type { StaffPort } from '../clients/staff.ts';
import { queueMessage } from '../messages/messages.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { applyOnce } from './once.ts';

const CONSUMER = 'notification.care_consents';

/** Pedido e revogação do consentimento de anotações (spec 020 US1, REQ-ANO-001/003). */
export const careConsentsTopology: Topology = {
  exchange: 'engagement.events',
  queue: CONSUMER,
  bindings: ['engagement.care_consent.requested.v1', 'engagement.care_consent.revoked.v1'],
  dlq: `${CONSUMER}.dlq`,
};

const eventData = z.object({
  request_id: z.uuid(),
  consumer_id: z.uuid(),
  business_id: z.uuid(),
  state: z.enum(['requested', 'granted', 'refused', 'no_answer', 'revoked']),
  channel: z.enum(['app', 'web', 'notice_link', 'counter_otp']).nullish(),
});

export async function applyCareConsentEvent(
  spaces: NotificationSpaces,
  ports: NotificationPorts,
  staff: StaffPort | undefined,
  env: Envelope,
): Promise<string | readonly string[] | null> {
  if (!env.tenant_id) return null;
  const e = eventData.parse(env.data);

  if (env.event_type === 'engagement.care_consent.requested.v1' && e.channel === 'notice_link') {
    return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, (trx) =>
      queueMessage(trx, {
        key: `${env.event_id}:${e.consumer_id}`,
        typeCode: 'care_consent_notice',
        consumerId: e.consumer_id,
        context: { request_id: e.request_id, business_id: e.business_id },
      }),
    );
  }

  if (env.event_type === 'engagement.care_consent.revoked.v1') {
    if (!staff) throw new Error('contatos da equipe não configurados');
    const businesses = await ports.businesses(env.tenant_id);
    const biz = businesses.find((b) => b.business_id === e.business_id);
    const branchId = biz?.branches[0]?.branch_id ?? e.business_id;
    const recipients = await staff.recipients({ tenantId: env.tenant_id, branchId, professionalId: null });
    const owners = recipients.filter((r) => r.role === 'owner');
    const targets = owners.length > 0 ? owners : recipients;
    return spaces.tenant(env.tenant_id).transaction().execute(async (trx) => {
      const queued: string[] = [];
      for (const r of targets) {
        const id = await queueMessage(trx, {
          key: `care_revoked:${env.event_id}:${r.person_id}`,
          typeCode: 'care_consent_revoked_staff',
          consumerId: r.person_id,
          context: { business_id: e.business_id, branch_id: branchId },
        });
        if (id) queued.push(id);
      }
      return queued;
    });
  }

  return null;
}

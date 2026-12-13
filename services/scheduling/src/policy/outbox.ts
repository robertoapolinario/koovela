import { randomUUID } from 'node:crypto';
import { enqueue } from '@koovela/platform-outbox';
import { DOMAIN, SCHEDULING_EXCHANGE } from '../domain.ts';

export async function publishPolicyEvent(
  trx: unknown,
  input: {
    readonly eventType: string;
    readonly tenantId: string;
    readonly actor: { readonly id: string; readonly type: string };
    readonly correlationId: string;
    readonly data: Record<string, unknown>;
  },
): Promise<void> {
  await enqueue(trx as never, DOMAIN, SCHEDULING_EXCHANGE, {
    event_id: randomUUID(),
    event_type: input.eventType,
    version: 1,
    tenant_id: input.tenantId,
    occurred_at: new Date().toISOString(),
    actor: { id: input.actor.id, type: input.actor.type === 'system' ? 'system' : 'user' },
    correlation_id: input.correlationId,
    data: input.data,
  });
}

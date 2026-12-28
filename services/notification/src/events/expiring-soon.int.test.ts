import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { domainModule } from '../index.ts';
import { applyExpiringSoonEvent, expiringSoonTopology } from './expiring-soon.ts';

let env: NotificationEnv;

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

describe('notification — consumidor de pacote a vencer (011 T064)', () => {
  it('registra o consumidor notification.payments.expiring_soon fora dos testes em domainModule.consumers', () => {
    const consumer = (domainModule.consumers ?? []).find((c) => c.topology.queue === expiringSoonTopology.queue);
    expect(consumer).toBeDefined();
    expect(consumer?.topology.exchange).toBe('payments.events');
    expect(consumer?.topology.bindings).toContain('payments.balance.expiring_soon.v1');
    expect(consumer?.topology.dlq).toBe('notification.payments.expiring_soon.dlq');
  });

  it('enfileira aviso package_balance_expiring sem PII, com sessões restantes e data, e é idempotente por event_id', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const consumerId = newId();
    const accountId = newId();
    const expiresAt = '2026-12-30T23:59:59.000Z';

    const event = createEnvelope({
      event_type: 'payments.balance.expiring_soon.v1',
      tenant_id: tenantId,
      occurred_at: new Date('2026-12-23T12:00:00.000Z'),
      actor: { id: 'payments-balances-daily', type: 'system' },
      correlation_id: newId(),
      data: {
        account_id: accountId,
        consumer_id: consumerId,
        remaining: 3,
        expires_at: expiresAt,
      },
    });

    const firstId = await applyExpiringSoonEvent(spaces, event);
    expect(firstId).toBeTruthy();

    // Reentrega do mesmo evento -> ignorada (idempotente)
    const secondId = await applyExpiringSoonEvent(spaces, event);
    expect(secondId).toBeNull();

    const rows = await spaces.tenant(tenantId)
      .selectFrom('notification_message')
      .select(['idempotency_key', 'type_code', 'context'])
      .where('type_code', '=', 'package_balance_expiring')
      .execute();

    expect(rows).toHaveLength(1);
    const rawContext = typeof rows[0]?.context === 'string' ? rows[0].context : JSON.stringify(rows[0]?.context);
    const ctx = JSON.parse(rawContext) as Record<string, unknown>;
    expect(ctx).toEqual({
      at: expiresAt,
      remaining: 3,
    });
    // Garante ausência de PII no contexto salvo
    for (const forbidden of ['email', 'phone', 'name', 'cpf']) {
      expect(Object.keys(ctx)).not.toContain(forbidden);
    }
  });
});

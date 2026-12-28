import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import type { DeliverDeps } from '../dispatch/deliver-types.ts';
import { deliverMessage } from '../dispatch/deliver.ts';
import { domainModule } from '../index.ts';
import { applyChargebackEvent, chargebackTopology } from './chargeback.ts';
import { applyExpiringSoonEvent } from './expiring-soon.ts';

let env: NotificationEnv;

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

describe('notification — chargeback aberto e pacote a vencer com entrega (011 item 8)', () => {
  it('registra o consumidor notification.payments.chargeback_opened em domainModule.consumers', () => {
    const consumer = (domainModule.consumers ?? []).find((c) => c.topology.queue === chargebackTopology.queue);
    expect(consumer).toBeDefined();
    expect(consumer?.topology.exchange).toBe('payments.events');
    expect(consumer?.topology.bindings).toContain('payments.chargeback.notify_requested.v1');
    expect(consumer?.topology.dlq).toBe('notification.payments.chargeback_opened.dlq');
  });

  it('consome payments.chargeback.notify_requested.v1 no formato real e avisa somente o Proprietário (idempotente, sem PII)', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const businessId = newId();
    const branchId = newId();
    const ownerId = newId();
    const proId = newId();
    const chargebackId = newId();
    const paymentId = newId();
    const appointmentId = newId();

    const sentEmails: Array<{ to: string; subject: string; text: string }> = [];
    const deps: DeliverDeps = {
      spaces,
      ports: {
        contact: async () => null,
        businesses: async () => [
          {
            business_id: businessId,
            name: 'Studio Bela',
            health_restrictions: false,
            branches: [{ branch_id: branchId, name: 'Matriz', timezone: 'America/Sao_Paulo' }],
          },
        ],
        itemName: async () => null,
        appointmentState: async () => null,
      },
      staff: {
        recipients: async () => [
          { person_id: ownerId, role: 'owner', name: 'Dona Bela', email: 'dono@studiobela.example' },
          { person_id: proId, role: 'professional', name: 'Pro Teste', email: 'pro@studiobela.example' },
        ],
      },
      senders: {
        email: {
          name: 'fake-email',
          send: async (msg) => {
            sentEmails.push({ to: msg.to, subject: msg.subject, text: msg.text });
            return { id: 'msg-cb-1' };
          },
        },
      },
      links: {
        manage: 'https://koovela.com/m',
        series: 'https://koovela.com/series',
        staffReviews: {
          manager: 'https://app.koovela.com/financeiro',
          professional: 'https://pro.koovela.com/agenda',
        },
      },
    };

    const event = createEnvelope({
      event_type: 'payments.chargeback.notify_requested.v1',
      tenant_id: tenantId,
      occurred_at: new Date('2026-12-28T12:00:00.000Z'),
      actor: { id: 'payments-webhooks', type: 'system' },
      correlation_id: newId(),
      data: {
        chargeback_id: chargebackId,
        payment_id: paymentId,
        appointment_id: appointmentId,
        amount_cents: 15990,
        due_at: '2027-01-05T23:59:59.000Z',
        reason_code: 'fraudulent',
      },
    });

    const ids = await applyChargebackEvent(deps, event);
    expect(ids).toHaveLength(1);

    // Reentrega do mesmo evento -> ignorada (idempotente)
    const duplicateIds = await applyChargebackEvent(deps, event);
    expect(duplicateIds).toHaveLength(0);

    const result = await deliverMessage(deps, tenantId, ids[0]!);
    expect(result).toBe('sent');
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]!.to).toBe('dono@studiobela.example');
    expect(sentEmails[0]!.subject).toContain('Contestação');
    expect(sentEmails[0]!.text).toContain('R$ 159,90');
    expect(sentEmails[0]!.text).toContain('05/01/2027');
    expect(sentEmails[0]!.text).toContain('fraudulent');

    const rows = await spaces.tenant(tenantId)
      .selectFrom('notification_message')
      .select(['type_code', 'context'])
      .where('type_code', '=', 'chargeback_opened')
      .execute();
    expect(rows).toHaveLength(1);
    const ctx = (typeof rows[0]!.context === 'string' ? JSON.parse(rows[0]!.context) : rows[0]!.context) as Record<string, unknown>;
    for (const forbidden of ['email', 'phone', 'name', 'cpf']) {
      expect(Object.keys(ctx)).not.toContain(forbidden);
    }
  });

  it('entrega package_balance_expiring (T064) com sessões restantes e data de validade', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const consumerId = newId();
    const accountId = newId();
    const businessId = newId();
    const branchId = newId();
    const expiresAt = '2027-01-10T15:00:00.000Z';

    const sentEmails: Array<{ to: string; subject: string; text: string }> = [];
    const deps: DeliverDeps = {
      spaces,
      ports: {
        contact: async () => ({
          name: 'Ana Silva',
          phone: '+5511999999999',
          email: 'ana@cliente.example',
          pre_registered: false,
        }),
        businesses: async () => [
          {
            business_id: businessId,
            name: 'Studio Bela',
            health_restrictions: false,
            branches: [{ branch_id: branchId, name: 'Matriz', timezone: 'America/Sao_Paulo' }],
          },
        ],
        itemName: async () => null,
        appointmentState: async () => null,
      },
      senders: {
        email: {
          name: 'fake-email',
          send: async (msg) => {
            sentEmails.push({ to: msg.to, subject: msg.subject, text: msg.text });
            return { id: 'msg-pkg-1' };
          },
        },
      },
      links: { manage: 'https://koovela.com/m', series: 'https://koovela.com/series' },
    };

    const event = createEnvelope({
      event_type: 'payments.balance.expiring_soon.v1',
      tenant_id: tenantId,
      occurred_at: new Date('2027-01-03T12:00:00.000Z'),
      actor: { id: 'payments-balances-daily', type: 'system' },
      correlation_id: newId(),
      data: {
        account_id: accountId,
        consumer_id: consumerId,
        remaining: 3,
        expires_at: expiresAt,
      },
    });

    const id = await applyExpiringSoonEvent(spaces, event);
    expect(id).toBeTruthy();

    const result = await deliverMessage(deps, tenantId, id!);
    expect(result).toBe('sent');
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]!.to).toBe('ana@cliente.example');
    expect(sentEmails[0]!.text).toContain('3 sessões restantes');
    expect(sentEmails[0]!.text).toContain('10/01');
  });
});

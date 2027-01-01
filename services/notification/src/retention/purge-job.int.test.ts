import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { domainModule } from '../index.ts';
import { purgeExpired, retentionJob } from './purge-job.ts';

/** Retenção dos avisos (T065): os prazos da tabela "Dados pessoais", com o banco real. */
let env: NotificationEnv;
beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
const bin = () => uuidToBin(newId());

it('a tarefa diária está registrada no workers', () => {
  expect(domainModule.jobs?.map((j) => [j.name, j.everyMs])).toContainEqual(['notification-retention', 86_400_000]);
});

it('apaga só o que passou do prazo, em todos os tenants', async () => {
  const spaces = env.openSpaces();
  const consumer = bin();
  const device = (token: string, state: string, days: number) => ({ id: bin(), consumer_id: consumer, channel: 'push', token_or_endpoint: token, metadata: '{}', state, suspend_reason: null, updated_at: ago(days) });
  await spaces.global.insertInto('notification_destination').values([device('velho-recusado', 'suspended', 31), device('novo-recusado', 'suspended', 29), device('velho-ativo', 'active', 400)]).execute();
  const item = (title: string, days: number) => ({ id: bin(), consumer_id: consumer, tenant_id: null, type_code: 'appointment_confirmed', title, body: 'x', manage_url: null, read_at: null, created_at: ago(days) });
  await spaces.global.insertInto('notification_inbox_item').values([item('velho', 91), item('novo', 89)]).execute();

  const tenants = [await env.provision(), await env.provision()];
  for (const tenantId of tenants) {
    const db = spaces.tenant(tenantId);
    for (const [key, state, days] of [['velha', 'sent', 366], ['presa', 'queued', 366], ['nova', 'sent', 364]] as const) {
      const id = bin();
      await db.insertInto('notification_message').values({ id, idempotency_key: key, type_code: 'appointment_confirmed', recipient_id: consumer, appointment_id: null, state, context: '{}', next_attempt_at: null, created_at: ago(days) }).execute();
      if (state === 'sent') {
        const delivery = () => ({ id: bin(), message_id: id, channel: 'sms', provider: 'p', provider_ref: null, state: 'sent', failure_reason: null, created_at: ago(days) });
        await db.insertInto('notification_delivery').values([delivery(), delivery()]).execute();
      }
    }
    // O link vence 24 h depois do atendimento: 90 dias depois do atendimento são 89 depois do vencimento.
    const link = (token_hash: string, days: number) => ({ id: bin(), appointment_id: bin(), consumer_id: consumer, token_hash, expires_at: ago(days), revoked_at: null });
    await db.insertInto('notification_manage_link').values([link('velho', 90), link('novo', 88)]).execute();
  }

  // Lote de um: o laço só para quando não há mais o que apagar.
  const first = await purgeExpired(spaces, [tenants[0]!], { batchSize: 1 });
  expect(first).toBe(2 + 2 + 1 + 1);
  await retentionJob(() => spaces).run(env.root);

  expect((await spaces.global.selectFrom('notification_destination').select('token_or_endpoint').orderBy('token_or_endpoint').execute()).map((r) => r.token_or_endpoint)).toEqual(['novo-recusado', 'velho-ativo']);
  expect((await spaces.global.selectFrom('notification_inbox_item').select('title').execute()).map((r) => r.title)).toEqual(['novo']);
  for (const tenantId of tenants) {
    const db = spaces.tenant(tenantId);
    expect((await db.selectFrom('notification_message').select('idempotency_key').orderBy('idempotency_key').execute()).map((r) => r.idempotency_key)).toEqual(['nova', 'presa']);
    expect(await db.selectFrom('notification_delivery').select('id').execute()).toHaveLength(2);
    expect((await db.selectFrom('notification_manage_link').select('token_hash').execute()).map((r) => r.token_hash)).toEqual(['novo']);
  }
});

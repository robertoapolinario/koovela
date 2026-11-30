import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, enqueue, newId, type Publisher } from '@koovela/platform-outbox';
import { startBusinessEnv, type BusinessEnv } from '../__tests__/business-env.ts';
import { TENANCY_EXCHANGE } from '../lifecycle/state-machine.ts';
import { tenantOutboxRelay } from './tenant-relay.ts';

// T074 — outbox no schema de cada tenant: dois tenants publicados, rollback não publica, reentrega sem duplicar (CONST IX; research R14).
let env: BusinessEnv;
let a: string;
let b: string;
beforeAll(async () => {
  env = await startBusinessEnv();
  a = await env.provision();
  b = await env.provision();
}, 300_000);
afterAll(async () => env?.stop());

const env1 = (tenantId: string) => createEnvelope({ event_type: 'tenancy.business.updated.v1', data: { business_id: newId() }, correlation_id: newId(), actor: { type: 'system', id: 'tenancy' }, tenant_id: tenantId });

describe('relay do outbox por tenant', () => {
  it('publica o outbox dos dois tenants, com o tenant no cabeçalho', async () => {
    for (const t of [a, b]) await enqueue(env.spaces.tenant(t) as never, 'tenancy', TENANCY_EXCHANGE, env1(t));
    const sent: { tenant: unknown; id: string }[] = [];
    const publisher: Publisher = { publish: async (_x, _k, _b, headers, id) => void sent.push({ tenant: headers['x-tenant-id'], id }) };
    const relay = tenantOutboxRelay({ spaces: () => env.spaces });
    expect(await relay(env.spaces.platform, publisher)).toBe(2);
    expect(sent.map((s) => s.tenant).sort()).toEqual([a, b].sort());
    // Rodar de novo não publica o que já foi.
    expect(await relay(env.spaces.platform, publisher)).toBe(0);
  });

  it('rollback na transação do estado não deixa evento para publicar', async () => {
    await env.spaces
      .tenant(a)
      .transaction()
      .execute(async (trx) => {
        await enqueue(trx as never, 'tenancy', TENANCY_EXCHANGE, env1(a));
        throw new Error('desfaz');
      })
      .catch(() => undefined);
    const relay = tenantOutboxRelay({ spaces: () => env.spaces });
    expect(await relay(env.spaces.platform, { publish: async () => undefined })).toBe(0);
  });

  it('falha ao publicar: o evento fica e sai na rodada seguinte, uma vez só', async () => {
    await enqueue(env.spaces.tenant(b) as never, 'tenancy', TENANCY_EXCHANGE, env1(b));
    const relay = tenantOutboxRelay({ spaces: () => env.spaces });
    await expect(
      relay(env.spaces.platform, {
        publish: async () => {
          throw new Error('broker fora');
        },
      }),
    ).resolves.toBe(0);
    const sent: string[] = [];
    expect(await relay(env.spaces.platform, { publish: async (_x, _k, _b, _h, id) => void sent.push(id) })).toBe(1);
    expect(await relay(env.spaces.platform, { publish: async (_x, _k, _b, _h, id) => void sent.push(id) })).toBe(0);
    expect(sent).toHaveLength(1);
  });
});

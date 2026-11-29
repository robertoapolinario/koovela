import Fastify from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startRedis, type StartedRedisContainer } from '@koovela/testing/containers';
import { ClientFlags, CLIENT_POLL_MS, EDGE_POLL_MS } from './client.ts';
import { redisSnapshotSource, redisSnapshotStore } from './redis.ts';
import { ServerFlags } from './server-provider.ts';
import type { FlagSnapshot } from './types.ts';

// T031 — uma mudança chega aos serviços (polling do Redis) e aos clientes (GET /v1/flags) em ≤ 60 s
// (REQ-FLG-005, SC-004/005). Aqui com intervalos curtos; os padrões de produção somam no máximo 60 s.
const T = '0190f0a1-0000-7000-8000-00000000000a';
let container: StartedRedisContainer;
let redis: Redis;
beforeAll(async () => {
  container = await startRedis();
  redis = new Redis(container.getConnectionUrl());
}, 120_000);
afterAll(async () => {
  redis?.disconnect();
  await container?.stop();
});

const snapshot = (include: string[], killOff = false): FlagSnapshot => ({
  version: `v-${include.length}-${killOff}`,
  environment: 'test',
  flags: {
    'platform.example_banner': { type: 'release', safe_value: false, client: true, state: 'active', config: { default: false, include } },
    'payments.checkout_kill': { type: 'kill_switch', safe_value: true, client: true, state: 'active', config: { default: true, kill_switch_off: killOff } },
  },
});

const waitFor = async (check: () => boolean, ms: number) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return check();
};

describe('propagação de flags', () => {
  it('padrões de produção: borda (5 s) + cliente (50 s) ≤ 60 s', () => {
    expect(EDGE_POLL_MS + CLIENT_POLL_MS).toBeLessThanOrEqual(60_000);
  });

  it('ligar para um tenant chega ao serviço e ao cliente; o interruptor desliga para todos', async () => {
    const store = redisSnapshotStore(redis, 'test');
    await store.write(snapshot([]));
    const service = new ServerFlags(redisSnapshotSource(redis, 'test'), { pollMs: 100 });
    service.start();
    const edge = Fastify();
    edge.get('/v1/flags', async () => ({ version: service.version, flags: service.evaluateAll({ tenantId: T }, { clientOnly: true }) }));
    const client = new ClientFlags({ fetcher: async () => ({ status: 200, body: (await edge.inject({ url: '/v1/flags' })).json() }), pollMs: 150 });
    await client.start();
    try {
      expect(client.isEnabled('platform.example_banner')).toBe(false);
      const t0 = Date.now();
      await store.write(snapshot([T]));
      expect(await waitFor(() => service.isEnabled('platform.example_banner', { tenantId: T }), 2_000)).toBe(true);
      expect(service.isEnabled('platform.example_banner', { tenantId: '0190f0a1-0000-7000-8000-00000000000b' })).toBe(false);
      expect(await waitFor(() => client.isEnabled('platform.example_banner'), 2_000)).toBe(true);
      expect(Date.now() - t0).toBeLessThan(2_000);
      await store.write(snapshot([T], true));
      expect(await waitFor(() => !client.isEnabled('payments.checkout_kill'), 2_000)).toBe(true);
    } finally {
      service.stop();
      client.stop();
    }
  });
});

import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { money } from '@koovela/platform-money';
import { newId } from '@koovela/platform-outbox';
import { TENANT_HEADER } from '@koovela/platform-tenancy';
import { ownerOf, startCatalogEnv, type CatalogEnv } from '../__tests__/catalog-env.ts';
import type { InternalCache } from './resolve.ts';
import { catalogPlugin } from '../plugin.ts';
import { createService } from '../services/services.ts';

// T027 — orçamento de latência p95 <= 10ms em `/v1/internal/catalog/services/{id}/version` aquecido (REQ-CAT-060).
let env: CatalogEnv;
beforeAll(async () => {
  env = await startCatalogEnv();
}, 180_000);
afterAll(async () => env?.stop());

describe('latência API interna version-at (REQ-CAT-060)', () => {
  it('responde com p95 <= 10 ms com cache em memória/Redis aquecido', async () => {
    const tId = await env.provision();
    const tdb = env.spaces.tenant(tId);
    const { businessId, branchIds } = await env.seedBusiness(tId, { branches: [{ name: 'Sede', state: 'active' }] });
    const svc = await createService({ tenant: tdb }, ownerOf(tId), {
      business_id: businessId,
      name: 'Consulta',
      duration_min: 30,
      price_kind: 'fixed',
      price: money(9000n),
    });

    const mem = new Map<string, string>();
    const cache: InternalCache = {
      get: async (k) => mem.get(k) ?? null,
      set: async (k, v) => void mem.set(k, v),
    };
    const SVC = 's'.repeat(40);
    const app = Fastify({ genReqId: () => newId() });
    await app.register(catalogPlugin, {
      db: env.spaces.platform,
      spaces: env.spaces,
      gatewayToken: 'g'.repeat(40),
      serviceToken: SVC,
      cache,
    });

    const at = new Date(Date.now() + 60_000).toISOString();
    const url = `/v1/internal/catalog/services/${svc.service_id}/version?branch_id=${branchIds[0]!}&at=${at}`;
    const headers = { authorization: `Bearer ${SVC}`, [TENANT_HEADER]: tId };
    // Aquecimento
    for (let i = 0; i < 5; i++) {
      const r = await app.inject({ method: 'GET', url, headers });
      expect(r.statusCode).toBe(200);
    }

    const samples: number[] = [];
    for (let i = 0; i < 100; i++) {
      const start = performance.now();
      const r = await app.inject({ method: 'GET', url, headers });
      expect(r.statusCode).toBe(200);
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.floor(samples.length * 0.95)]!;
    expect(p95).toBeLessThanOrEqual(10);
    await app.close();
  });
});

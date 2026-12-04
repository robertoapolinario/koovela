import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { money } from '@koovela/platform-money';
import { newId } from '@koovela/platform-outbox';
import { GATEWAY_TOKEN_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { ownerOf, startCatalogEnv, type CatalogEnv } from '../__tests__/catalog-env.ts';
import { catalogPlugin } from '../plugin.ts';
import { createService, createServiceGroup } from '../services/services.ts';

// T052 — orçamento de latência da vitrine pública (p95 <= 80 ms com catálogo realista; REQ-CAT-061).
let env: CatalogEnv;
beforeAll(async () => {
  env = await startCatalogEnv();
}, 180_000);
afterAll(async () => env?.stop());

describe('latência vitrine pública (REQ-CAT-061)', () => {
  it('GET /v1/public/{slug}/catalog mantém p95 <= 80 ms', async () => {
    const tId = await env.provision();
    const tdb = env.spaces.tenant(tId);
    const owner = ownerOf(tId);
    const { businessId, slug } = await env.seedBusiness(tId, {
      slug: 'studio-perf',
      branches: [{ name: 'Centro', state: 'active' }],
    });
    const grp = await createServiceGroup({ tenant: tdb }, owner, { business_id: businessId, name: 'Cabelo' });
    for (let i = 0; i < 12; i++) {
      await createService({ tenant: tdb }, owner, {
        business_id: businessId,
        group_id: grp.group_id,
        name: `Serviço ${i + 1}`,
        duration_min: 30,
        price_kind: 'fixed',
        price: money(5000n + BigInt(i * 500)),
      });
    }

    const GW = 'g'.repeat(40);
    const app = Fastify({ genReqId: () => newId() });
    await app.register(catalogPlugin, {
      db: env.spaces.platform,
      spaces: env.spaces,
      gatewayToken: GW,
      serviceToken: 's'.repeat(40),
      cache: false,
    });

    const url = `/v1/public/${slug}/catalog`;
    const headers = { [GATEWAY_TOKEN_HEADER]: GW, [TENANT_HEADER]: tId };
    for (let i = 0; i < 3; i++) {
      expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(200);
    }

    const samples: number[] = [];
    for (let i = 0; i < 50; i++) {
      const start = performance.now();
      const res = await app.inject({ method: 'GET', url, headers });
      expect(res.statusCode).toBe(200);
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.floor(samples.length * 0.95)]!;
    expect(p95).toBeLessThanOrEqual(80);
    await app.close();
  });
});

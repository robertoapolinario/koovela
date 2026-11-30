import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { assertIsolation, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import { currentTenant } from '@koovela/platform-tenancy';
import { startBusinessEnv, ownerOf, type BusinessEnv } from './__tests__/business-env.ts';
import { businessApi } from './business-api.ts';
import { createBusiness } from './business/business.ts';
import { createBranch } from './branches/branches.ts';
import { registerBusinessIsolationCases } from './business.isolation.cases.ts';
import { businessRoutes } from './http/business.ts';

// T066 — suíte de isolamento da spec 005 (pnpm test:isolation): A tenta os recursos de B → 404.
const GW = 'g'.repeat(40);
let env: BusinessEnv;
let app: FastifyInstance;
beforeAll(async () => {
  env = await startBusinessEnv();
  const { a, b } = isolationTenants();
  await env.provision(a.tenant_id);
  await env.provision(b.tenant_id);
  app = Fastify({ genReqId: () => newId() });
  await app.register(businessRoutes, { api: businessApi({ spaces: env.spaces, crypto: async () => env.crypto, geocoder: env.geocoder, purge: async () => undefined, env: 'test' }), gatewayToken: () => GW });
  registerBusinessIsolationCases({
    app,
    gatewayToken: GW,
    async seedBusiness() {
      const tenant = currentTenant() as string;
      const deps = { platform: env.spaces.platform, tenant: env.spaces.tenant(tenant), crypto: env.crypto, geocoder: env.geocoder };
      const tag = newId().slice(-8).replace(/\d/g, (d) => String.fromCharCode(103 + Number(d)));
      const b = await createBusiness(deps, ownerOf(tenant), { name: `Isolado ${tag}`, verticalCode: 'nails' });
      const br = await createBranch(deps, ownerOf(tenant), { businessId: b.business_id, name: 'Centro' });
      return { businessId: b.business_id, branchId: br.branch_id };
    },
  });
}, 300_000);
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

describe('isolamento da spec 005', () => {
  it('Proprietário do tenant A → negócio, filial, horário, prontidão, visitas e QR do tenant B = não encontrado', async () => {
    expect(isolationCases().filter((c) => c.name.startsWith('spec 005')).length).toBe(12);
    const results = await runIsolationMatrix();
    console.table(results);
    assertIsolation(results);
  });
});

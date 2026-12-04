import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { money } from '@koovela/platform-money';
import { newId } from '@koovela/platform-outbox';
import { currentTenant } from '@koovela/platform-tenancy';
import { assertIsolation, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import { ownerOf, startCatalogEnv, type CatalogEnv } from './__tests__/catalog-env.ts';
import { createCombo } from './combos/combos.ts';
import { registerCatalogIsolationCases } from './isolation.cases.ts';
import { createPackage } from './packages/packages.ts';
import { catalogPlugin } from './plugin.ts';
import { createService, createServiceGroup } from './services/services.ts';

// T050 — suíte de isolamento multi-tenant da spec 006 (`pnpm test:isolation`).
const GW = 'g'.repeat(40);
const SVC = 's'.repeat(40);
let env: CatalogEnv;
let app: FastifyInstance;

beforeAll(async () => {
  env = await startCatalogEnv();
  const { a, b } = isolationTenants();
  await env.provision(a.tenant_id);
  await env.provision(b.tenant_id);

  app = Fastify({ genReqId: () => newId() });
  await app.register(catalogPlugin, {
    db: env.spaces.platform,
    spaces: env.spaces,
    gatewayToken: GW,
    serviceToken: SVC,
    store: env.store,
    cdnBaseUrl: 'https://cdn.koovela.com',
    maxBytes: 5_000_000,
    purge: async () => undefined,
    cache: false,
  });

  registerCatalogIsolationCases({
    app,
    gatewayToken: GW,
    serviceToken: SVC,
    async seedCatalog() {
      const tenantId = currentTenant() as string;
      const tdb = env.spaces.tenant(tenantId);
      const owner = ownerOf(tenantId);
      const { businessId, branchIds } = await env.seedBusiness(tenantId, {
        branches: [{ name: 'Unidade Única', state: 'active' }],
      });
      const group = await createServiceGroup({ tenant: tdb }, owner, { business_id: businessId, name: 'Cabelo' });
      const emptyGroup = await createServiceGroup({ tenant: tdb }, owner, { business_id: businessId, name: `Livre ${newId().slice(-6)}` });
      const s1 = await createService({ tenant: tdb }, owner, {
        business_id: businessId,
        group_id: group.group_id,
        name: `Corte ${newId().slice(-6)}`,
        duration_min: 45,
        price_kind: 'fixed',
        price: money(7000n),
      });
      const s2 = await createService({ tenant: tdb }, owner, {
        business_id: businessId,
        group_id: group.group_id,
        name: `Escova ${newId().slice(-6)}`,
        duration_min: 45,
        price_kind: 'fixed',
        price: money(8000n),
      });
      const sFree = await createService({ tenant: tdb }, owner, {
        business_id: businessId,
        name: `Avulso ${newId().slice(-6)}`,
        duration_min: 30,
        price_kind: 'fixed',
        price: money(5000n),
      });
      const combo = await createCombo({ tenant: tdb }, owner, {
        business_id: businessId,
        name: `Combo ${newId().slice(-6)}`,
        steps: [s1.service_id, s2.service_id],
        price: money(12000n),
      });
      const pkg = await createPackage({ tenant: tdb }, owner, {
        business_id: businessId,
        name: `Pacote ${newId().slice(-6)}`,
        item_kind: 'service',
        item_id: s1.service_id,
        sessions: 4,
        price: money(24000n),
        validity_days: 90,
        scope: 'all_branches',
        refund_rule: 'proportional_unused',
      });
      return {
        businessId,
        branchId: branchIds[0]!,
        groupId: group.group_id,
        deletableGroupId: emptyGroup.group_id,
        serviceId: s1.service_id,
        deletableServiceId: sFree.service_id,
        versionId: s1.current_version.service_version_id,
        comboId: combo.combo_id,
        packageId: pkg.package_id,
      };
    },
  });
}, 300_000);

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

describe('isolamento multi-tenant do catalog (spec 006)', () => {
  it('recurso do tenant B responde 404 para o tenant A em todas as rotas registradas', async () => {
    expect(isolationCases().filter((c) => c.domain === 'catalog').length).toBe(11);
    const results = await runIsolationMatrix();
    console.table(results);
    assertIsolation(results);
  });
});

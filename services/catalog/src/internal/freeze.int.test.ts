import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { money } from '@koovela/platform-money';
import { ownerOf, startCatalogEnv, type CatalogEnv } from '../__tests__/catalog-env.ts';
import { createCombo } from '../combos/combos.ts';
import { createPackage } from '../packages/packages.ts';
import { createService, updateService } from '../services/services.ts';
import { moneyToJson } from '../services/money.ts';
import { getComboPlan, getPackageVersionAt, getServiceVersionAt, getVersionById } from './resolve.ts';

// T026 — integração de congelamento histórico: editar serviço para R$80 não altera a versão v1 (R$50) já gravada.
let env: CatalogEnv;
beforeAll(async () => {
  env = await startCatalogEnv();
}, 180_000);
afterAll(async () => env?.stop());

describe('congelamento e resolução histórica por versão e instante (MySQL real)', () => {
  it('getVersionById e getServiceVersionAt preservam integralmente preço e duração antigos após edição', async () => {
    const tId = await env.provision();
    const tdb = env.spaces.tenant(tId);
    const owner = ownerOf(tId);
    const { businessId, branchIds } = await env.seedBusiness(tId, { branches: [{ name: 'Sede', state: 'active' }] });
    const branchId = branchIds[0]!;

    const t0 = new Date('2026-12-01T10:00:00.000Z');
    const t1 = new Date('2026-12-02T10:00:00.000Z');
    const t2 = new Date('2026-12-03T10:00:00.000Z');

    const svc = await createService({ tenant: tdb, now: () => t0 }, owner, {
      business_id: businessId,
      name: 'Hidratação',
      duration_min: 30,
      prep_min: 5,
      cleanup_min: 5,
      price_kind: 'fixed',
      price: money(5000n),
    });
    const v1Id = svc.current_version.service_version_id;

    const svc2 = await updateService({ tenant: tdb, now: () => t2 }, owner, svc.service_id, {
      duration_min: 60,
      price: money(8000n),
    });
    const v2Id = svc2.current_version.service_version_id;
    expect(v1Id).not.toBe(v2Id);

    // Consulta pela versão congelada no agendamento antigo devolve R$50 e 30min
    const frozenV1 = (await getVersionById({ tenant: tdb, tenantId: tId }, v1Id)) as {
      kind: string;
      data: { duration_min: number; price: ReturnType<typeof moneyToJson> };
    };
    expect(frozenV1.kind).toBe('service');
    expect(frozenV1.data.price.amount_cents).toBe(5000);
    expect(frozenV1.data.duration_min).toBe(30);

    // Consulta temporal `at = t1` resolve v1 (R$50), `at = t2 + 1h` resolve v2 (R$80)
    const atT1 = (await getServiceVersionAt({ tenant: tdb, tenantId: tId }, svc.service_id, branchId, t1)) as {
      service_version_id: string;
      price: ReturnType<typeof moneyToJson>;
    };
    expect(atT1.service_version_id).toBe(v1Id);
    expect(atT1.price.amount_cents).toBe(5000);

    const atNow = (await getServiceVersionAt({ tenant: tdb, tenantId: tId }, svc.service_id, branchId, new Date('2026-12-04T10:00:00.000Z'))) as {
      service_version_id: string;
      price: ReturnType<typeof moneyToJson>;
    };
    expect(atNow.service_version_id).toBe(v2Id);
    expect(atNow.price.amount_cents).toBe(8000);

    // Plano de combo + resolução de pacote respeitam prep apenas na 1ª etapa e cleanup na última
    const sB = await createService({ tenant: tdb, now: () => t2 }, owner, {
      business_id: businessId,
      name: 'Escova',
      duration_min: 40,
      prep_min: 10,
      cleanup_min: 15,
      price_kind: 'fixed',
      price: money(7000n),
    });
    const combo = await createCombo({ tenant: tdb, now: () => t2 }, owner, {
      business_id: businessId,
      name: 'Hidrata + Escova',
      steps: [svc.service_id, sB.service_id],
      gap_min: 5,
      price: money(12000n),
    });
    const plan = (await getComboPlan({ tenant: tdb, tenantId: tId }, combo.combo_id, branchId, new Date('2026-12-04T10:00:00.000Z'))) as {
      steps: { prep_min: number; cleanup_min: number; discount_share: ReturnType<typeof moneyToJson> }[];
    };
    expect(plan.steps).toHaveLength(2);
    expect(plan.steps[0]!.prep_min).toBe(5);
    expect(plan.steps[0]!.cleanup_min).toBe(0);
    expect(plan.steps[1]!.prep_min).toBe(0);
    expect(plan.steps[1]!.cleanup_min).toBe(15);

    const pkg = await createPackage({ tenant: tdb, now: () => t2 }, owner, {
      business_id: businessId,
      name: '5 Hidratações',
      item_kind: 'service',
      item_id: svc.service_id,
      sessions: 5,
      price: money(35000n),
      validity_days: 90,
      scope: 'all_branches',
      refund_rule: 'proportional_unused',
    });
    const pkgResolved = (await getPackageVersionAt({ tenant: tdb, tenantId: tId }, pkg.package_id, new Date('2026-12-04T10:00:00.000Z'))) as {
      package_version_id: string;
      sessions: number;
    };
    expect(pkgResolved.package_version_id).toBe(pkg.package_version_id);
    expect(pkgResolved.sessions).toBe(5);
  });
});

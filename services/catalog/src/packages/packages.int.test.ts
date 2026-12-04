import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { money } from '@koovela/platform-money';
import { ownerOf, startCatalogEnv, type CatalogEnv } from '../__tests__/catalog-env.ts';
import { createCombo } from '../combos/combos.ts';
import { getPublicCatalog } from '../public/catalog.ts';
import { createService, updateService } from '../services/services.ts';
import { createPackage, updatePackage } from './packages.ts';

// T039 — integração MySQL real de pacotes: canal automático em saúde (`on_site_only` + oculto na vitrine anônima),
// pacote sobre serviço e sobre combo, valor por sessão, economia, vigência futura e desativação cascata.
let env: CatalogEnv;
beforeAll(async () => {
  env = await startCatalogEnv();
}, 180_000);
afterAll(async () => env?.stop());

describe('pacotes de sessões e canal de saúde (MySQL real)', () => {
  it('deriva sell_channel por vertical, oculta pacotes on_site_only na vitrine pública e preserva versões', async () => {
    const tId = await env.provision();
    const tdb = env.spaces.tenant(tId);
    const owner = ownerOf(tId);

    // 1. Negócio de estética (price_display=public → online_and_on_site)
    const aes = await env.seedBusiness(tId, {
      slug: 'estetica-vip',
      vertical_code: 'aesthetics',
      price_display: 'public',
      branches: [{ name: 'Unidade A', state: 'active' }],
    });
    const s1 = await createService({ tenant: tdb }, owner, {
      business_id: aes.businessId,
      name: 'Drenagem Linfática',
      duration_min: 60,
      price_kind: 'fixed',
      price: money(15000n),
    });
    const s2 = await createService({ tenant: tdb }, owner, {
      business_id: aes.businessId,
      name: 'Massagem Modeladora',
      duration_min: 60,
      price_kind: 'fixed',
      price: money(15000n),
    });
    const combo = await createCombo({ tenant: tdb }, owner, {
      business_id: aes.businessId,
      name: 'Corporal Completo',
      steps: [s1.service_id, s2.service_id],
      price: money(25000n),
    });

    const pCombo = await createPackage({ tenant: tdb }, owner, {
      business_id: aes.businessId,
      name: '5x Corporal',
      item_kind: 'combo',
      item_id: combo.combo_id,
      sessions: 5,
      price: money(100000n),
      validity_days: 180,
      scope: 'all_branches',
      refund_rule: 'proportional_minus_fee',
      refund_fee: money(2000n),
    });
    expect(pCombo.sell_channel).toBe('online_and_on_site');
    expect(pCombo.price_per_session.amount_cents).toBe(20000);
    expect(pCombo.savings?.amount_cents).toBe(25000);

    const pComboV2 = await updatePackage({ tenant: tdb }, owner, pCombo.package_id, { sessions: 10, price: money(190000n) });
    expect(pComboV2.sessions).toBe(10);
    expect(pComboV2.price_per_session.amount_cents).toBe(19000);

    const aesPub = await getPublicCatalog({ tenant: tdb, tenantId: tId }, 'estetica-vip');
    expect(aesPub.groups.flatMap((g) => g.items).some((i) => i.kind === 'package' && i.id === pCombo.package_id)).toBe(true);

    // 2. Negócio de saúde (price_display=never → on_site_only; oculto na vitrine anônima)
    const health = await env.seedBusiness(tId, {
      slug: 'clinica-vida',
      vertical_code: 'psychology',
      price_display: 'never',
      branches: [{ name: 'Consultório', state: 'active' }],
    });
    const hs = await createService({ tenant: tdb }, owner, {
      business_id: health.businessId,
      name: 'Sessão de Terapia',
      duration_min: 50,
      price_kind: 'fixed',
      price: money(20000n),
    });
    const hPkg = await createPackage({ tenant: tdb }, owner, {
      business_id: health.businessId,
      name: '4 Sessões Terapia',
      item_kind: 'service',
      item_id: hs.service_id,
      sessions: 4,
      price: money(72000n),
      validity_days: 90,
      scope: 'purchase_branch',
      refund_rule: 'proportional_unused',
    });
    expect(hPkg.sell_channel).toBe('on_site_only');

    const healthPub = await getPublicCatalog({ tenant: tdb, tenantId: tId }, 'clinica-vida');
    const healthItems = healthPub.groups.flatMap((g) => g.items);
    expect(healthItems.some((i) => i.kind === 'package')).toBe(false);
    expect(JSON.stringify(healthPub)).not.toContain('amount_cents');

    // Desativar o serviço base inativa o pacote dependente
    await updateService({ tenant: tdb }, owner, hs.service_id, { state: 'inactive' });
    const hPkgAfter = await tdb.selectFrom('catalog_package').select('state').where('name', '=', '4 Sessões Terapia').executeTakeFirstOrThrow();
    expect(hPkgAfter.state).toBe('inactive');
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { money } from '@koovela/platform-money';
import { uuidToBin } from '@koovela/platform-tenancy';
import { ownerOf, startCatalogEnv, type CatalogEnv } from '../__tests__/catalog-env.ts';
import { setBranchAvailability } from '../branches/branches.ts';
import { createService } from '../services/services.ts';
import { createCombo, isComboAvailableAtBranch, listCombos, updateCombo } from './combos.ts';
import { stepChangedConsumer } from './on-step-changed.ts';

// T032 — integração MySQL real de combos: rateio congelado na versão, economia vs preço por filial (oculta se combo >= filial),
// indisponibilidade quando etapa indisponível na filial e auto-inativação por evento de etapa arquivada/inativa.
let env: CatalogEnv;
beforeAll(async () => {
  env = await startCatalogEnv();
}, 180_000);
afterAll(async () => env?.stop());

describe('combos, economia por filial e eventos de etapa (MySQL real)', () => {
  it('valida fixed-only, compara economia contra preço da filial e reage a indisponibilidade/arquivamento de etapa', async () => {
    const tId = await env.provision();
    const tdb = env.spaces.tenant(tId);
    const owner = ownerOf(tId);
    const { businessId, branchIds } = await env.seedBusiness(tId, {
      branches: [{ name: 'Matriz', state: 'active' }, { name: 'Faria Lima', state: 'active' }],
    });
    const b1 = branchIds[0]!;
    const b2 = branchIds[1]!;

    const sFrom = await createService({ tenant: tdb }, owner, {
      business_id: businessId,
      name: 'Diagnóstico Capilar',
      duration_min: 30,
      price_kind: 'from',
      price: money(4000n),
    });
    const s1 = await createService({ tenant: tdb }, owner, {
      business_id: businessId,
      name: 'Mão',
      duration_min: 30,
      price_kind: 'fixed',
      price: money(5000n),
    });
    const s2 = await createService({ tenant: tdb }, owner, {
      business_id: businessId,
      name: 'Pé',
      duration_min: 30,
      price_kind: 'fixed',
      price: money(5000n),
    });

    // Serviço `from` não é permitido no combo na v1.0
    await expect(
      createCombo({ tenant: tdb }, owner, {
        business_id: businessId,
        name: 'Inválido',
        steps: [sFrom.service_id, s1.service_id],
        price: money(8000n),
      }),
    ).rejects.toMatchObject({ code: 'catalog.combo_requires_fixed_price', status: 422 });

    // Combo: R$85 contra soma padrão R$100 → economia R$15
    const combo = await createCombo({ tenant: tdb }, owner, {
      business_id: businessId,
      name: 'Pé e Mão',
      steps: [s1.service_id, s2.service_id],
      gap_min: 5,
      price: money(8500n),
    });
    expect(combo.savings?.amount_cents).toBe(1500);
    expect(combo.total_duration_min).toBe(65);

    // Na filial b2, desconto promocional avulso derruba Pé para R$30 → soma R$80 < combo R$85 → oculta `savings` e emite aviso
    await setBranchAvailability({ tenant: tdb }, owner, s2.service_id, b2, { price: money(3000n) });
    const listB2 = await listCombos({ tenant: tdb }, owner, { businessId, branchId: b2 });
    const viewB2 = listB2.items.find((c) => c.combo_id === combo.combo_id)!;
    expect(viewB2.savings).toBeNull();
    expect(viewB2.warnings).toContain('catalog.combo_price_above_branch_sum');

    // Etapa indisponível em b1 torna combo indisponível apenas em b1
    await setBranchAvailability({ tenant: tdb }, owner, s1.service_id, b1, { available: false });
    expect(await isComboAvailableAtBranch(tdb, combo.combo_id, b1, new Date(Date.now() + 500))).toBe(false);
    expect(await isComboAvailableAtBranch(tdb, combo.combo_id, b2, new Date(Date.now() + 500))).toBe(true);

    // `catalog.service.deactivated.v1` → `stepChangedConsumer` inativa combo idempotentemente
    const consumer = stepChangedConsumer(() => env.spaces);
    const ev = createEnvelope({
      event_type: 'catalog.service.deactivated.v1',
      data: { item_kind: 'service', item_id: s1.service_id, business_id: businessId, state: 'archived' },
      tenant_id: tId,
      correlation_id: newId(),
      actor: { type: 'user', id: owner.accountId },
    });
    expect(await consumer.handle(null, ev)).toBe('cascaded_service');
    expect(await consumer.handle(null, ev)).toBe('duplicate');

    const row = await tdb.selectFrom('catalog_combo').select('state').where('combo_id', '=', uuidToBin(combo.combo_id)).executeTakeFirstOrThrow();
    expect(row.state).toBe('inactive');

    // Edição de combo reativado gera versão 2
    const edited = await updateCombo({ tenant: tdb }, owner, combo.combo_id, { state: 'active', price: money(8000n) });
    expect(edited.state).toBe('active');
    expect(edited.price.amount_cents).toBe(8000);

    const { tenancySyncConsumer } = await import('../business-ref.ts');
    const syncConsumer = tenancySyncConsumer(() => env.spaces);
    const biz2 = newId();
    const draftEv = createEnvelope({
      event_type: 'tenancy.business.updated.v1',
      data: { business_id: biz2, slug: 'studio-sync', vertical_code: 'nails', price_display: 'public', state: 'draft' },
      tenant_id: tId,
      correlation_id: newId(),
      actor: { type: 'user', id: owner.accountId },
    });
    const pubEv = createEnvelope({
      event_type: 'tenancy.business.published.v1',
      data: { business_id: biz2, slug: 'studio-sync', vertical_code: 'nails', price_display: 'public', state: 'published' },
      tenant_id: tId,
      correlation_id: newId(),
      actor: { type: 'user', id: owner.accountId },
    });
    expect(await syncConsumer.handle(null, draftEv)).toBe('business_synced');
    expect(await syncConsumer.handle(null, pubEv)).toBe('business_synced');
    expect(await syncConsumer.handle(null, pubEv)).toBe('duplicate');
    const refRow = await tdb.selectFrom('catalog_business_ref').select(['state', 'slug']).where('business_id', '=', uuidToBin(biz2)).executeTakeFirstOrThrow();
    expect(refRow).toEqual({ state: 'published', slug: 'studio-sync' });
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { money } from '@koovela/platform-money';
import { managerOf, ownerOf, startCatalogEnv, type CatalogEnv } from '../__tests__/catalog-env.ts';
import { upsertBranchRef } from '../business-ref.ts';
import { effectiveServicePriceAt, setBranchAvailability } from './branches.ts';
import { branchClonedConsumer, copyCatalogForClonedBranch } from './on-branch-cloned.ts';
import { createService } from '../services/services.ts';

// T020 — integração MySQL real de disponibilidade por filial, preço próprio, reversão para padrão e clonagem idempotente.
let env: CatalogEnv;
beforeAll(async () => {
  env = await startCatalogEnv();
}, 180_000);
afterAll(async () => env?.stop());

describe('disponibilidade e preço por filial + clonagem (MySQL real)', () => {
  it('sobrescreve preço na filial, reverte para herança do padrão e copia catálogo na clonagem sem duplicar', async () => {
    const tId = await env.provision();
    const tdb = env.spaces.tenant(tId);
    const owner = ownerOf(tId);
    const { businessId, branchIds } = await env.seedBusiness(tId, {
      branches: [{ name: 'Matriz', state: 'active' }, { name: 'Moema', state: 'active' }],
    });
    const b1 = branchIds[0]!;
    const b2 = branchIds[1]!;

    const svc = await createService({ tenant: tdb }, owner, {
      business_id: businessId,
      name: 'Escova Modelada',
      duration_min: 45,
      price_kind: 'fixed',
      price: money(8000n),
    });

    // Gerente da filial b1 define preço próprio R$95 e pausa na b1; b2 continua R$80
    const mgr1 = managerOf(tId, b1);
    const up = await setBranchAvailability({ tenant: tdb }, mgr1, svc.service_id, b1, { available: true, price: money(9500n) });
    expect(up.effective_price.amount_cents).toBe(9500);
    expect(up.branch_price?.amount_cents).toBe(9500);

    const eff1 = await effectiveServicePriceAt(tdb, svc.service_id, b1, new Date(Date.now() + 500));
    const eff2 = await effectiveServicePriceAt(tdb, svc.service_id, b2, new Date(Date.now() + 500));
    expect(eff1.price.cents).toBe(9500n);
    expect(eff2.price.cents).toBe(8000n);

    // Gerente de b1 tentando editar b2 → 404
    await expect(setBranchAvailability({ tenant: tdb }, mgr1, svc.service_id, b2, { available: false })).rejects.toMatchObject({ status: 404 });

    // Clonagem de b1 → bClone copia disponibilidade e preço próprio (9500), mas edições posteriores em bClone são independentes
    const bClone = newId();
    await upsertBranchRef(tdb, { branch_id: bClone, business_id: businessId, name: 'Matriz (nova)', slug: null, state: 'draft' });
    const consumer = branchClonedConsumer(() => env.spaces);
    const cloneEnv = createEnvelope({
      event_type: 'tenancy.branch.cloned.v1',
      data: { source_branch_id: b1, target_branch_id: bClone },
      tenant_id: tId,
      correlation_id: newId(),
      actor: { type: 'user', id: owner.accountId },
    });
    expect(await consumer.handle(null, cloneEnv)).toBe('cloned');
    expect(await consumer.handle(null, cloneEnv)).toBe('duplicate');

    const effClone = await effectiveServicePriceAt(tdb, svc.service_id, bClone, new Date(Date.now() + 1000));
    expect(effClone.available).toBe(true);
    expect(effClone.price.cents).toBe(9500n);

    // Reverter preço em b1 não altera bClone
    const reverted = await setBranchAvailability({ tenant: tdb }, owner, svc.service_id, b1, { price: null });
    expect(reverted.branch_price).toBeNull();
    expect(reverted.effective_price.amount_cents).toBe(8000);
    expect((await effectiveServicePriceAt(tdb, svc.service_id, bClone, new Date(Date.now() + 1000))).price.cents).toBe(9500n);

    // Chamada direta idempotente não sobrescreve bClone já populada
    expect(await copyCatalogForClonedBranch(tdb, { tenantId: tId, sourceBranchId: b2, targetBranchId: bClone })).toBe(0);
  });
});

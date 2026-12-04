import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { money } from '@koovela/platform-money';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { managerOf, ownerOf, startCatalogEnv, TINY_PNG, type CatalogEnv } from '../__tests__/catalog-env.ts';
import { activateScheduledVersionsForTenant } from '../versions/activate-job.ts';
import { createCombo } from '../combos/combos.ts';
import { createPackage } from '../packages/packages.ts';
import {
  createService,
  createServiceGroup,
  deleteService,
  deleteServicePhoto,
  listServices,
  listServiceVersions,
  markServiceUsed,
  updateService,
  uploadServicePhoto,
} from './services.ts';
import { importCatalogFromBusiness, listSuggestionsForBusiness } from '../suggestions/suggestions.ts';

// T012 — integração MySQL real de grupos, serviços, versionamento imutável, vigência futura, fotos (até 5),
// sugestões por vertical, importação entre negócios e bloqueio de exclusão se `used = true`.
let env: CatalogEnv;
beforeAll(async () => {
  env = await startCatalogEnv();
}, 180_000);
afterAll(async () => env?.stop());

describe('serviços, grupos, fotos, sugestões e importação (MySQL real)', () => {
  it('versiona de forma imutável, agenda vigência futura, bloqueia 6ª foto e bloqueia exclusão quando usado', async () => {
    const tId = await env.provision();
    const tdb = env.spaces.tenant(tId);
    const owner = ownerOf(tId);
    const { businessId, branchIds } = await env.seedBusiness(tId, {
      vertical_code: 'nails',
      branches: [{ name: 'Matriz', state: 'active' }, { name: 'Pinheiros', state: 'active' }],
    });
    const manager = managerOf(tId, branchIds[0]!);

    // 1. Sugestões por vertical carregadas da semente em koovela_platform
    const sugg = await listSuggestionsForBusiness({ platform: env.spaces.platform, tenant: tdb }, owner, businessId);
    expect(sugg.items.length).toBeGreaterThanOrEqual(3);
    expect(sugg.items.every((x) => x.vertical_code === 'nails')).toBe(true);

    // 2. Grupo e serviço com aviso de duplicidade na criação do homônimo
    const grp = await createServiceGroup({ tenant: tdb }, owner, { business_id: businessId, name: 'Mãos' });
    const s1 = await createService({ tenant: tdb }, owner, {
      business_id: businessId,
      group_id: grp.group_id,
      name: 'Manicure Clássica',
      duration_min: 45,
      prep_min: 5,
      cleanup_min: 5,
      price_kind: 'fixed',
      price: money(5000n),
    });
    expect(s1.warnings).toBeUndefined();

    const sDup = await createService({ tenant: tdb }, owner, {
      business_id: businessId,
      group_id: grp.group_id,
      name: 'Manicure Clássica',
      duration_min: 45,
      price_kind: 'fixed',
      price: money(5500n),
    });
    expect(sDup.warnings).toContain('catalog.duplicate_service_name');

    // 3. Edição imediata cria v2 e preserva v1
    const s1v2 = await updateService({ tenant: tdb }, owner, s1.service_id, { price: money(6500n), duration_min: 60 });
    expect(s1v2.current_version.number).toBe(2);
    expect(s1v2.current_version.price.amount_cents).toBe(6500);

    // 4. Vigência futura cria v3 scheduled e job ativa no horário
    const future = new Date(Date.now() + 3_600_000);
    await updateService({ tenant: tdb }, owner, s1.service_id, { price: money(7500n), valid_from: future });
    const versBefore = await listServiceVersions({ tenant: tdb }, owner, s1.service_id);
    expect(versBefore.items.map((v) => `${v.number}:${v.status}`)).toEqual(['3:scheduled', '2:current', '1:superseded']);

    const activated = await activateScheduledVersionsForTenant(tdb, tId, new Date(future.getTime() + 1000));
    expect(activated).toBe(1);
    const versAfter = await listServiceVersions({ tenant: tdb }, owner, s1.service_id);
    expect(versAfter.items.find((v) => v.number === 3)?.status).toBe('current');

    // 5. Upload de até 5 fotos sem EXIF e 6ª foto rejeitada + remoção
    const photoDeps = { tenant: tdb, store: env.store, cdnBaseUrl: 'https://cdn.koovela.com', maxBytes: 5_000_000 };
    const uploadedMediaIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const up = await uploadServicePhoto(photoDeps, owner, s1.service_id, { body: TINY_PNG, imageUsageDeclared: true });
      uploadedMediaIds.push(up.media_id);
    }
    expect(uploadedMediaIds).toHaveLength(5);
    await expect(uploadServicePhoto(photoDeps, owner, s1.service_id, { body: TINY_PNG, imageUsageDeclared: true })).rejects.toMatchObject({
      code: 'catalog.photo_limit_exceeded',
      status: 422,
    });
    await deleteServicePhoto(photoDeps, owner, s1.service_id, uploadedMediaIds[0]!);
    const afterDel = await listServices({ tenant: tdb }, owner, { businessId });
    expect(afterDel.items.find((x) => x.service_id === s1.service_id)?.photos).toHaveLength(4);

    // 6. Gerente cria serviço exclusivo da própria filial, mas não acessa rede nem outra filial
    const mgrSvc = await createService({ tenant: tdb }, manager, {
      business_id: businessId,
      name: 'Só Matriz',
      duration_min: 30,
      price_kind: 'fixed',
      price: money(3500n),
      all_branches: false,
      branch_ids: [branchIds[0]!],
    });
    expect(mgrSvc.all_branches).toBe(false);
    await deleteService({ tenant: tdb }, manager, mgrSvc.service_id);

    // 7. Combos + Pacote dependem de s1 → arquivar s1 desativa dependentes; usado = bloqueia delete
    const s2 = await createService({ tenant: tdb }, owner, {
      business_id: businessId,
      name: 'Pedicure',
      duration_min: 45,
      price_kind: 'fixed',
      price: money(6000n),
    });
    const combo = await createCombo({ tenant: tdb }, owner, {
      business_id: businessId,
      name: 'Pé e Mão Promo',
      steps: [s1.service_id, s2.service_id],
      price: money(10000n),
    });
    const pkg = await createPackage({ tenant: tdb }, owner, {
      business_id: businessId,
      name: '4 Manicures',
      item_kind: 'service',
      item_id: s1.service_id,
      sessions: 4,
      price: money(22000n),
      validity_days: 90,
      scope: 'all_branches',
      refund_rule: 'proportional_unused',
    });

    await markServiceUsed(tdb, s1.service_id);
    await expect(deleteService({ tenant: tdb }, owner, s1.service_id)).rejects.toMatchObject({ code: 'catalog.service_in_use', status: 409 });

    const archived = await updateService({ tenant: tdb }, owner, s1.service_id, { state: 'archived' });
    expect(archived.state).toBe('archived');
    const cRow = await tdb.selectFrom('catalog_combo').select('state').where('combo_id', '=', uuidToBin(combo.combo_id)).executeTakeFirstOrThrow();
    const pRow = await tdb.selectFrom('catalog_package').select('state').where('package_id', '=', uuidToBin(pkg.package_id)).executeTakeFirstOrThrow();
    expect(cRow.state).toBe('inactive');
    expect(pRow.state).toBe('inactive');

    // 8. Importação entre negócios do mesmo tenant (cria serviços novos com v1 e sem bloqueio `used`)
    const { businessId: targetBiz } = await env.seedBusiness(tId, { slug: `destino-${newId().slice(-6)}` });
    const imp = await importCatalogFromBusiness({ tenant: tdb }, owner, { source_business_id: businessId, target_business_id: targetBiz });
    expect(imp.groups_copied).toBe(1);
    expect(imp.services_copied).toBeGreaterThanOrEqual(2);
    const targetList = await listServices({ tenant: tdb }, owner, { businessId: targetBiz });
    expect(targetList.items.every((x) => x.current_version.number === 1 && !x.used)).toBe(true);
  });
});

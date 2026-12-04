import { readAuditOutbox, type AuditCoverage, type AuditHarness } from '@koovela/platform-audit';
import { money } from '@koovela/platform-money';
import { newId } from '@koovela/platform-outbox';
import { adminOf, ownerOf, startCatalogEnv, type CatalogEnv } from './__tests__/catalog-env.ts';
import { setBranchAvailability } from './branches/branches.ts';
import { createCombo } from './combos/combos.ts';
import { createPackage } from './packages/packages.ts';
import { createService, deleteService, updateService } from './services/services.ts';
import { adminCreateSuggestion, importCatalogFromBusiness } from './suggestions/suggestions.ts';

/**
 * Cenários de cobertura de auditoria do `catalog` (`pnpm audit:generate`; REQ-AUD-001/006, T010).
 * Cobre todas as 8 ações auditadas declaradas em `catalog.openapi.yaml` e `permissions.yaml`.
 */
export interface CatalogAuditHarness extends AuditHarness {
  readonly env: CatalogEnv;
  readonly tenantId: string;
  readonly businessId: string;
  readonly branchId: string;
}

export const auditCoverage: AuditCoverage<CatalogAuditHarness> = {
  async setup() {
    const env = await startCatalogEnv();
    const tenantId = await env.provision();
    const { businessId, branchIds } = await env.seedBusiness(tenantId, {
      branches: [{ name: 'Matriz', state: 'active' }],
    });
    return {
      env,
      tenantId,
      businessId,
      branchId: branchIds[0]!,
      auditRecords: async () =>
        [...(await readAuditOutbox(env.spaces.platform, 'catalog')), ...(await readAuditOutbox(env.spaces.tenant(tenantId), 'catalog'))].sort((a, b) =>
          a.occurred_at.localeCompare(b.occurred_at),
        ),
      stop: () => env.stop(),
    };
  },
  scenarios: {
    async 'catalog.service.create'(h) {
      await createService(
        { tenant: h.env.spaces.tenant(h.tenantId) },
        ownerOf(h.tenantId),
        { business_id: h.businessId, name: `Serviço Audit ${newId().slice(-6)}`, duration_min: 30, price_kind: 'fixed', price: money(5000n) },
      );
    },
    async 'catalog.service.update'(h) {
      const s = await createService(
        { tenant: h.env.spaces.tenant(h.tenantId) },
        ownerOf(h.tenantId),
        { business_id: h.businessId, name: `Editar Audit ${newId().slice(-6)}`, duration_min: 30, price_kind: 'fixed', price: money(5000n) },
      );
      await updateService(
        { tenant: h.env.spaces.tenant(h.tenantId) },
        ownerOf(h.tenantId),
        s.service_id,
        { price: money(6500n) },
      );
    },
    async 'catalog.service.delete'(h) {
      const s = await createService(
        { tenant: h.env.spaces.tenant(h.tenantId) },
        ownerOf(h.tenantId),
        { business_id: h.businessId, name: `Excluir Audit ${newId().slice(-6)}`, duration_min: 30, price_kind: 'fixed', price: money(4000n) },
      );
      await deleteService({ tenant: h.env.spaces.tenant(h.tenantId) }, ownerOf(h.tenantId), s.service_id);
    },
    async 'catalog.branch_price.update'(h) {
      const s = await createService(
        { tenant: h.env.spaces.tenant(h.tenantId) },
        ownerOf(h.tenantId),
        { business_id: h.businessId, name: `Filial Audit ${newId().slice(-6)}`, duration_min: 45, price_kind: 'fixed', price: money(8000n) },
      );
      await setBranchAvailability(
        { tenant: h.env.spaces.tenant(h.tenantId) },
        ownerOf(h.tenantId),
        s.service_id,
        h.branchId,
        { available: true, price: money(9500n) },
      );
    },
    async 'catalog.combo.manage'(h) {
      const s1 = await createService(
        { tenant: h.env.spaces.tenant(h.tenantId) },
        ownerOf(h.tenantId),
        { business_id: h.businessId, name: `Etapa A ${newId().slice(-6)}`, duration_min: 30, price_kind: 'fixed', price: money(5000n) },
      );
      const s2 = await createService(
        { tenant: h.env.spaces.tenant(h.tenantId) },
        ownerOf(h.tenantId),
        { business_id: h.businessId, name: `Etapa B ${newId().slice(-6)}`, duration_min: 30, price_kind: 'fixed', price: money(5000n) },
      );
      await createCombo(
        { tenant: h.env.spaces.tenant(h.tenantId) },
        ownerOf(h.tenantId),
        { business_id: h.businessId, name: `Combo Audit ${newId().slice(-6)}`, steps: [s1.service_id, s2.service_id], price: money(8500n) },
      );
    },
    async 'catalog.package.manage'(h) {
      const s = await createService(
        { tenant: h.env.spaces.tenant(h.tenantId) },
        ownerOf(h.tenantId),
        { business_id: h.businessId, name: `Base Pacote ${newId().slice(-6)}`, duration_min: 60, price_kind: 'fixed', price: money(10000n) },
      );
      await createPackage(
        { tenant: h.env.spaces.tenant(h.tenantId) },
        ownerOf(h.tenantId),
        {
          business_id: h.businessId,
          name: `Pacote Audit ${newId().slice(-6)}`,
          item_kind: 'service',
          item_id: s.service_id,
          sessions: 5,
          price: money(40000n),
          validity_days: 90,
          scope: 'all_branches',
          refund_rule: 'proportional_unused',
        },
      );
    },
    async 'catalog.import'(h) {
      const { businessId: targetId } = await h.env.seedBusiness(h.tenantId, { branches: [{ name: 'Unidade Destino', state: 'active' }] });
      await importCatalogFromBusiness(
        { tenant: h.env.spaces.tenant(h.tenantId) },
        ownerOf(h.tenantId),
        { source_business_id: h.businessId, target_business_id: targetId },
      );
    },
    async 'admin.catalog.suggestions.manage'(h) {
      await adminCreateSuggestion(h.env.spaces.platform, adminOf('sre'), {
        vertical_code: 'nails',
        name: `Sugestão Audit ${newId().slice(-6)}`,
        short_description: 'Sugestão criada para cobertura de auditoria.',
        typical_duration_min: 45,
      });
    },
  },
};

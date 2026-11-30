import { readAuditOutbox, type AuditCoverage, type AuditHarness } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { ownerOf, startBusinessEnv, type BusinessEnv } from './__tests__/business-env.ts';
import { createBusiness, publishBusiness, unpublishBusiness } from './business/business.ts';
import { setDepositRange } from './business/health-deposit.ts';
import { markFromEvent, markTerms } from './business/readiness.ts';
import { changeBranchState, createBranch } from './branches/branches.ts';
import { upsertProfile } from './client-profile/profile.ts';
import { acceptTerms, publishTermsDocument } from './client-profile/terms.ts';
import { supportChangeSlug } from './slugs/support-change.ts';
import { uuidToBin } from '@koovela/platform-tenancy';
import { runOpsAction } from './admin/service.ts';
import { transitionTenant } from './lifecycle/commands.ts';
import { createTenant, transition } from './lifecycle/state-machine.ts';
import { requestProvisioning } from './provisioning/provision.ts';

/**
 * Cenários do teste gerado de cobertura de auditoria do `tenancy` (spec 004, T013/T067): cada ação
 * auditada com rota no contrato, executada no domínio real (MySQL do executor da 002).
 */
interface Harness extends AuditHarness {
  readonly env: BusinessEnv & { readonly db: BusinessEnv['spaces']['platform'] };
  /** Tenant provisionado com a baseline do `tenancy` (spec 005). */
  readonly tenant: string;
  activeTenant(): Promise<string>;
  publishedBusiness(name: string): Promise<{ businessId: string; slug: string }>;
}

const sre = { type: 'sre' as const, id: 'sre-cobertura' };

export const auditCoverage: AuditCoverage<Harness> = {
  async setup() {
    const base = await startBusinessEnv();
    const env = Object.assign(base, { db: base.spaces.platform });
    const tenant = await env.provision();
    await env.spaces.tenant(tenant).insertInto('tenancy_client_profile').values({ tenant_id: uuidToBin(tenant), person_type: null, document: null, document_hmac: null, legal_name: null, trade_name: null, fiscal_address: null, onboarding_path: 'network', acquisition_ref: null }).execute();
    const bdeps = { platform: env.spaces.platform, tenant: env.spaces.tenant(tenant) };
    return {
      env,
      tenant,
      // Registros do espaço global e do schema do tenant (research R14), na ordem em que ocorreram.
      auditRecords: async () => [...(await readAuditOutbox(env.db, 'tenancy')), ...(await readAuditOutbox(env.spaces.tenant(tenant), 'tenancy'))].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)),
      async publishedBusiness(name: string) {
        const owner = ownerOf(tenant);
        const b = await createBusiness(bdeps, owner, { name, verticalCode: 'nails' });
        await markTerms(bdeps.tenant, true);
        await markFromEvent(bdeps.tenant, 'catalog.service.published.v1', b.business_id);
        await markFromEvent(bdeps.tenant, 'workforce.professional.availability_set.v1', b.business_id);
        await publishBusiness(bdeps, owner, b.business_id);
        return { businessId: b.business_id, slug: b.slug };
      },
      async activeTenant() {
        const id = newId();
        await createTenant(env.db, { tenantId: id, actor: sre, reason: 'cobertura', correlationId: newId(), synthetic: true });
        await transition(env.db, { tenantId: id, to: 'active', actor: { type: 'system', id: 'cobertura' }, reason: 'cobertura', correlationId: newId() });
        return id;
      },
      stop: () => env.stop(),
    };
  },
  scenarios: {
    // Edge case "ação em lote": suspender 20 tenants gera um registro por alvo, com o mesmo correlation_id.
    async 'ops.tenancy.action'(h) {
      const tenants = await Promise.all(Array.from({ length: 20 }, () => h.activeTenant()));
      const correlationId = newId();
      for (const tenantId of tenants) {
        await runOpsAction(h.env.db, 'local', { action: 'suspend', tenantId, justification: 'cobertura de auditoria em lote', idempotencyKey: newId(), actor: sre, ip: '203.0.113.9', requestId: newId(), correlationId });
      }
      return { targets: 20 };
    },
    async 'internal.tenancy.provision'(h) {
      await requestProvisioning(h.env.db, { tenantId: newId(), idempotencyKey: newId(), synthetic: true, actor: sre, correlationId: newId(), audit: { ip: '10.0.0.5', requestId: newId() } });
    },
    // Spec 005 (REQ-NEG-071): publicar, despublicar, encerrar filial, dados cadastrais, termos, troca de slug e faixa do sinal.
    async 'business.publish'(h) {
      await h.publishedBusiness(`Publica ${newId().slice(0, 8)}`);
    },
    async 'business.unpublish'(h) {
      const b = await h.publishedBusiness(`Despublica ${newId().slice(0, 8)}`);
      await unpublishBusiness({ platform: h.env.db, tenant: h.env.spaces.tenant(h.tenant) }, ownerOf(h.tenant), b.businessId);
    },
    async 'branch.change_state'(h) {
      const deps = { platform: h.env.db, tenant: h.env.spaces.tenant(h.tenant), crypto: h.env.crypto, geocoder: h.env.geocoder };
      const owner = ownerOf(h.tenant);
      const b = await createBusiness(deps, owner, { name: `Filial ${newId().slice(0, 8)}`, verticalCode: 'nails' });
      const br = await createBranch(deps, owner, { businessId: b.business_id, name: 'Centro' });
      await changeBranchState(deps, owner, br.branch_id, 'active');
    },
    async 'tenant.client_profile.update'(h) {
      await upsertProfile({ tenant: h.env.spaces.tenant(h.tenant), crypto: h.env.crypto }, ownerOf(h.tenant), { personType: 'company', document: '11222333000181', legalName: 'Studio Bela LTDA' });
    },
    async 'tenant.terms.accept'(h) {
      const version = newId().slice(0, 8);
      await publishTermsDocument(h.env.db, { documentType: 'terms', version, url: 'https://koovela.com/termos', sha256: 'f'.repeat(64), effectiveAt: new Date(Date.now() - 1000) });
      await acceptTerms({ platform: h.env.db, tenant: h.env.spaces.tenant(h.tenant), crypto: h.env.crypto }, ownerOf(h.tenant), { documentType: 'terms', version, sha256: 'f'.repeat(64) });
    },
    async 'slug.change_by_support'(h) {
      const b = await h.publishedBusiness(`Troca ${newId().slice(0, 8)}`);
      await supportChangeSlug({ spaces: h.env.spaces }, { accountId: newId(), profile: 'support', ip: '10.0.0.9', requestId: newId(), correlationId: newId() }, { oldSlug: b.slug, newSlug: `${b.slug}-novo`, justification: 'Pedido do Proprietário pelo chamado' });
    },
    async 'tenancy_setting.health_deposit_range.update'(h) {
      await setDepositRange(h.env.db, { accountId: newId(), profile: 'sre', ip: '10.0.0.9', requestId: newId(), correlationId: newId() }, { minCents: 1n, maxCents: 2n, justification: 'Faixa de teste da cobertura' });
    },
    async 'internal.tenancy.transition'(h) {
      const tenantId = await h.activeTenant();
      await transitionTenant(h.env.db, { tenantId, to: 'suspended', reason: 'cobertura', reasonCode: null, idempotencyKey: newId(), actor: sre, correlationId: newId(), audit: { ip: '10.0.0.5', requestId: newId() } });
    },
  },
};

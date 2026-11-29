import { readAuditOutbox, type AuditCoverage, type AuditHarness } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { startRegistry, type RegistryEnv } from './__tests__/registry-env.ts';
import { runOpsAction } from './admin/service.ts';
import { transitionTenant } from './lifecycle/commands.ts';
import { createTenant, transition } from './lifecycle/state-machine.ts';
import { requestProvisioning } from './provisioning/provision.ts';

/**
 * Cenários do teste gerado de cobertura de auditoria do `tenancy` (spec 004, T013/T067): cada ação
 * auditada com rota no contrato, executada no domínio real (MySQL do executor da 002).
 */
interface Harness extends AuditHarness {
  readonly env: RegistryEnv;
  activeTenant(): Promise<string>;
}

const sre = { type: 'sre' as const, id: 'sre-cobertura' };

export const auditCoverage: AuditCoverage<Harness> = {
  async setup() {
    const env = await startRegistry();
    return {
      env,
      auditRecords: () => readAuditOutbox(env.db, 'tenancy'),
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
    async 'internal.tenancy.transition'(h) {
      const tenantId = await h.activeTenant();
      await transitionTenant(h.env.db, { tenantId, to: 'suspended', reason: 'cobertura', reasonCode: null, idempotencyKey: newId(), actor: sre, correlationId: newId(), audit: { ip: '10.0.0.5', requestId: newId() } });
    },
  },
};

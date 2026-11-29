import { currentTenant } from '@koovela/platform-tenancy';
import { registerIsolationCase } from '@koovela/testing-isolation';

/**
 * Casos de isolamento do `backoffice` (spec 004, T066; REQ-TEN-044, REQ-AUD-015, REQ-FLG-004): a trilha
 * do tenant e as flags avaliadas só alcançam o tenant da credencial. Rodam em
 * `backoffice.isolation.int.test.ts` (pnpm test:isolation).
 */
export interface BackofficeIsolationDeps {
  /** Trilha do próprio tenant, como o Proprietário do tenant indicado (tenant vindo do gateway). */
  readonly tenantAudit: (tenantId: string, query?: string) => Promise<{ status: number; body: unknown }>;
  /** Grava um registro de auditoria do tenant indicado; devolve o audit_id. */
  readonly seedRecord: (tenantId: string) => Promise<string>;
  /** Flags avaliadas para a equipe do tenant indicado (`GET /v1/flags`). */
  readonly flagsAs: (tenantId: string, query?: string) => Promise<Record<string, boolean>>;
  /** Liga a flag de exemplo só para o tenant indicado. */
  readonly enableExampleFor: (tenantId: string) => Promise<void>;
}

export function registerBackofficeIsolationCases(d: BackofficeIsolationDeps): void {
  registerIsolationCase<string>({
    domain: 'backoffice',
    name: 'GET /v1/tenant/audit/records: registro de outro tenant na lista',
    kind: 'cacheRead',
    seed: async (owner) => d.seedRecord(owner.tenant_id),
    attempt: async (auditId) => {
      const r = await d.tenantAudit(currentTenant() as string);
      const items = (r.body as { items?: { audit_id: string }[] }).items ?? [];
      return { kind: 'cacheRead', value: items.find((i) => i.audit_id === auditId) };
    },
  });
  registerIsolationCase<string>({
    domain: 'backoffice',
    name: 'GET /v1/flags: regra ligada só para outro tenant',
    kind: 'cacheRead',
    seed: async (owner) => {
      await d.enableExampleFor(owner.tenant_id);
      return owner.tenant_id;
    },
    attempt: async (other) => {
      const flags = await d.flagsAs(currentTenant() as string, `tenant_id=${other}`);
      return { kind: 'cacheRead', value: flags['platform.example_banner'] ? 'vazou' : undefined };
    },
  });
}

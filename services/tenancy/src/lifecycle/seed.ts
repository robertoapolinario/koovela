import type { Kysely } from 'kysely';
import type { Baseline, DbAccess } from '@koovela/migrations';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb, TenantState } from '../db.ts';
import { provisionWithRetry, requestProvisioning } from '../provisioning/provision.ts';
import type { Actor } from './state-machine.ts';

/**
 * Tenants sintéticos (spec 002, T067; REQ-TEN-060; data-model.md `tenant.synthetic`): garante que os
 * tenants pedidos existam e estejam `active`, provisionando pelo mesmo código do `workers`
 * (`provisionWithRetry`, com a trava por tenant). Idempotente: a chave `seed:<tenant_id>` devolve o
 * mesmo pedido; tenant já ativo fica como está; `provisioning_failed` recebe um pedido novo.
 * Só fora de produção (o comando recusa em `production`).
 */
export interface SeedDeps {
  readonly db: Kysely<TenancyDb>;
  readonly migrator: DbAccess;
  readonly baselines: readonly Baseline[];
  readonly actor: Actor;
  readonly concurrency?: number;
}

export interface SeedResult {
  readonly created: readonly string[];
  readonly existing: readonly string[];
  readonly failed: readonly string[];
}

export async function ensureSyntheticTenants(deps: SeedDeps, tenantIds: readonly string[]): Promise<SeedResult> {
  const created: string[] = [];
  const existing: string[] = [];
  const failed: string[] = [];
  const one = async (tenantId: string) => {
    const row = await deps.db.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', uuidToBin(tenantId)).executeTakeFirst();
    if (row && row.state !== 'provisioning' && row.state !== 'provisioning_failed') {
      existing.push(tenantId);
      return;
    }
    const key = row?.state === 'provisioning_failed' ? `seed:${tenantId}:${newId()}` : `seed:${tenantId}`;
    const req = await requestProvisioning(deps.db, { tenantId, idempotencyKey: key, synthetic: true, actor: deps.actor, correlationId: newId() });
    await provisionWithRetry({ db: deps.db, migrator: deps.migrator, baselines: deps.baselines }, req.request_id);
    // O resultado é o estado final: com `busy`, o job do workers pegou o mesmo pedido e ainda roda.
    ((await waitFinal(deps, tenantId)) === 'active' ? created : failed).push(tenantId);
  };
  const size = Math.max(1, deps.concurrency ?? 4);
  for (let i = 0; i < tenantIds.length; i += size) await Promise.all(tenantIds.slice(i, i + size).map(one));
  return { created, existing, failed };
}

async function waitFinal(deps: SeedDeps, tenantId: string, timeoutMs = 180_000): Promise<TenantState | undefined> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const row = await deps.db.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', uuidToBin(tenantId)).executeTakeFirst();
    if (row && row.state !== 'provisioning') return row.state;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return undefined;
}

export interface TenantListItem {
  readonly tenant_id: string;
  readonly state: TenantState;
  readonly state_reason: string | null;
  readonly synthetic: boolean;
  readonly domain_versions: Readonly<Record<string, number>>;
}

/** `tenant list`: estado e versão por domínio de cada tenant, em ordem de criação. */
export async function listTenants(db: Kysely<TenancyDb>): Promise<TenantListItem[]> {
  const tenants = await db.selectFrom('tenancy_tenant').select(['tenant_id', 'state', 'state_reason', 'synthetic']).orderBy('tenant_id').execute();
  const versions = await db.selectFrom('tenancy_tenant_domain_version').select(['tenant_id', 'domain', 'version']).execute();
  return tenants.map((t) => ({
    tenant_id: binToUuid(t.tenant_id),
    state: t.state,
    state_reason: t.state_reason,
    synthetic: Boolean(t.synthetic),
    domain_versions: Object.fromEntries(versions.filter((v) => v.tenant_id.equals(t.tenant_id)).map((v) => [v.domain, Number(v.version)])),
  }));
}

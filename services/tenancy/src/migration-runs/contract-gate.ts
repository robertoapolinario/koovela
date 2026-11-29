import type { Kysely } from 'kysely';
import type { LoadedMigration } from '@koovela/migrations';
import { AppError } from '@koovela/platform-errors';
import type { TenancyDb } from '../db.ts';

/**
 * Portão da fase `contract` (spec 002, T045; REQ-TEN-036; research R4). Uma migração `contract`
 * remove o que a versão anterior do código ainda usa, então só roda quando 100% dos tenants do alvo
 * já estão na versão nova: todos têm aplicada a migração imediatamente anterior a ela no domínio.
 *
 * Por isso `expand` e `contract` do mesmo domínio não vão na mesma execução: a `expand` vai num
 * release, a `contract` num release seguinte. A consulta usa o registro
 * (`tenancy_tenant_domain_version`), conferido diariamente contra `t_x._migrations` (T081).
 */
export interface ContractBlock {
  readonly domain: string;
  readonly version: number;
  readonly name: string;
  /** Tenants do alvo ainda abaixo da versão anterior à `contract`. */
  readonly behind: number;
}

export async function contractBlocks(
  db: Kysely<TenancyDb>,
  tenantIds: readonly Buffer[],
  migrations: readonly LoadedMigration[],
): Promise<ContractBlock[]> {
  const contracts = migrations.filter((m) => m.phase === 'contract');
  if (contracts.length === 0 || tenantIds.length === 0) return [];
  const versions = await db
    .selectFrom('tenancy_tenant_domain_version')
    .select(['tenant_id', 'domain', 'version'])
    .where('tenant_id', 'in', tenantIds)
    .where('domain', 'in', [...new Set(contracts.map((m) => m.domain))])
    .execute();
  const out: ContractBlock[] = [];
  for (const m of contracts) {
    // A versão anterior à contract no domínio (a última expand/migrate que ela contrai).
    const required = Math.max(0, ...migrations.filter((x) => x.domain === m.domain && x.version < m.version).map((x) => x.version));
    const behind = tenantIds.filter((id) => Number(versions.find((v) => v.domain === m.domain && v.tenant_id.equals(id))?.version ?? 0) < required).length;
    if (behind > 0) out.push({ domain: m.domain, version: m.version, name: m.name, behind });
  }
  return out;
}

/** Recusa a execução se alguma `contract` pendente não passa no portão. */
export function assertContractGate(blocks: readonly ContractBlock[]): void {
  const b = blocks[0];
  if (b) throw new AppError('tenancy.contract_gate_blocked', 409, { vars: { domain: b.domain, version: b.version, behind: b.behind } });
}

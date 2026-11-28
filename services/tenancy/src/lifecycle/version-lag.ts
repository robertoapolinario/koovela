import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, MAX_ACCEPTED_LAG } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import type { Actor } from './state-machine.ts';
import { suspend } from './suspension.ts';

/**
 * Suspensão automática por atraso de versão (spec 002, T046; REQ-TEN-037). Um tenant `active` ou
 * `migration_pending` com mais de `MAX_ACCEPTED_LAG` versões de atraso em qualquer domínio do alvo
 * vai para `suspended`, com `state_reason = version_lag`. O alerta crítico é
 * `TenantSuspendedVersionLag` (infra/observability/alerts/tenancy.yml), pela métrica
 * `tenancy_tenants{state="suspended",reason="version_lag"}`.
 *
 * A versão é a da última migração aplicada no domínio (data-model.md `tenant_domain_version.version`).
 * O orquestrador chama isto ao fim de uma execução concluída, com o alvo dela: só aí o código da
 * versão nova entra em uso. Depois de `canary_failed` o release para e o código antigo segue, então
 * não há atraso a punir.
 */
export const VERSION_LAG_REASON = 'version_lag' as const;

export interface LaggingTenant {
  readonly tenantId: string;
  readonly domain: string;
  readonly lag: number;
}

export async function laggingTenants(db: Kysely<TenancyDb>, target: Readonly<Record<string, number>>): Promise<LaggingTenant[]> {
  const domains = Object.keys(target);
  if (domains.length === 0) return [];
  const tenants = await db.selectFrom('tenancy_tenant').select('tenant_id').where('state', 'in', ['active', 'migration_pending']).execute();
  if (tenants.length === 0) return [];
  const versions = await db
    .selectFrom('tenancy_tenant_domain_version')
    .select(['tenant_id', 'domain', 'version'])
    .where('tenant_id', 'in', tenants.map((t) => t.tenant_id))
    .where('domain', 'in', domains)
    .execute();
  const out: LaggingTenant[] = [];
  for (const t of tenants) {
    let worst: LaggingTenant | undefined;
    for (const d of domains) {
      const have = Number(versions.find((v) => v.domain === d && v.tenant_id.equals(t.tenant_id))?.version ?? 0);
      const lag = (target[d] as number) - have;
      if (lag > MAX_ACCEPTED_LAG && (!worst || lag > worst.lag)) worst = { tenantId: binToUuid(t.tenant_id), domain: d, lag };
    }
    if (worst) out.push(worst);
  }
  return out;
}

/** Suspende os tenants atrasados. Devolve os suspensos agora. */
export async function suspendLagging(
  db: Kysely<TenancyDb>,
  target: Readonly<Record<string, number>>,
  ctx: { readonly actor: Actor; readonly correlationId: string },
): Promise<LaggingTenant[]> {
  const out: LaggingTenant[] = [];
  for (const t of await laggingTenants(db, target)) {
    try {
      await suspend(db, {
        tenantId: t.tenantId,
        reason: VERSION_LAG_REASON,
        source: 'tenancy',
        actor: ctx.actor,
        note: `atraso de ${t.lag} versões em ${t.domain} (máximo ${MAX_ACCEPTED_LAG})`,
        correlationId: ctx.correlationId,
      });
      out.push(t);
    } catch (e) {
      if (!(e instanceof AppError && e.code === 'tenancy.transition_not_allowed')) throw e;
    }
  }
  return out;
}

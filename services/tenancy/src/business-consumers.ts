import type { Kysely } from 'kysely';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb } from './db.ts';
import { markFromEvent } from './business/readiness.ts';
import { TENANCY_EXCHANGE } from './lifecycle/state-machine.ts';
import { completeOnboarding, type OnboardingDeps } from './onboarding/orchestrator.ts';
import { applyProjection } from './slugs/registry.ts';
import type { Spaces } from './tenant-db.ts';

/**
 * Consumidores da spec 005 no `workers` (filas com DLQ, efeitos idempotentes):
 *   - `tenancy.onboarding`: tenant ativo (`tenancy.tenant.provisioned.v1`) → termina o onboarding (T023);
 *   - `tenancy.slug-projection`: publicação e troca de slug → projeção do gateway e cache (T013);
 *   - `tenancy.readiness.*`: serviço publicado (006) e profissional com horário (007) → prontidão (T025).
 */
export const onboardingTopology: Topology = { exchange: TENANCY_EXCHANGE, queue: 'tenancy.onboarding', bindings: ['tenancy.tenant.provisioned.v1'], dlq: 'tenancy.onboarding.dlq' };
export const slugProjectionTopology: Topology = { exchange: TENANCY_EXCHANGE, queue: 'tenancy.slug-projection', bindings: ['tenancy.business.published.v1', 'tenancy.slug.changed.v1'], dlq: 'tenancy.slug-projection.dlq' };
export const catalogReadinessTopology: Topology = { exchange: 'catalog.events', queue: 'tenancy.readiness.catalog', bindings: ['catalog.service.published.v1'], dlq: 'tenancy.readiness.catalog.dlq' };
export const workforceReadinessTopology: Topology = { exchange: 'workforce.events', queue: 'tenancy.readiness.workforce', bindings: ['workforce.professional.availability_set.v1'], dlq: 'tenancy.readiness.workforce.dlq' };

export function onboardingConsumer(deps: () => Promise<OnboardingDeps>) {
  return {
    topology: onboardingTopology,
    async handle(_db: Kysely<TenancyDb>, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      return completeOnboarding(await deps(), env.tenant_id, env.correlation_id);
    },
  };
}

/** Reaplica a projeção de todos os slugs do negócio (o atual, os que redirecionam e os bloqueados). */
export async function syncBusinessSlugs(spaces: Spaces, businessId: string, dropCache?: (keys: string[]) => Promise<unknown>): Promise<number> {
  const rows = await spaces.platform.selectFrom('tenancy_slug_registry').selectAll().where('business_id', '=', uuidToBin(businessId)).where('state', '!=', 'reserved').execute();
  await applyProjection(
    spaces,
    rows.map((r) => ({ slug: r.slug, tenantId: binToUuid(r.tenant_id), businessId, state: r.state, redirectTo: r.redirect_to })),
    dropCache,
  );
  return rows.length;
}

export function slugProjectionConsumer(spaces: () => Spaces, dropCache?: () => Promise<(keys: string[]) => Promise<unknown>>) {
  return {
    topology: slugProjectionTopology,
    async handle(_db: Kysely<TenancyDb>, env: Envelope): Promise<string> {
      const businessId = (env.data as { business_id?: string }).business_id;
      if (!businessId) return 'ignored';
      await syncBusinessSlugs(spaces(), businessId, dropCache ? await dropCache() : undefined);
      return 'projected';
    },
  };
}

export function readinessConsumer(topology: Topology, spaces: () => Spaces) {
  return {
    topology,
    async handle(_db: Kysely<TenancyDb>, env: Envelope): Promise<string> {
      const businessId = (env.data as { business_id?: string }).business_id;
      if (!env.tenant_id || !businessId) return 'ignored';
      return (await markFromEvent(spaces().tenant(env.tenant_id), env.event_type, businessId)) ? 'marked' : 'ignored';
    },
  };
}

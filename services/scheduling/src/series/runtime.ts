import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { DomainJob } from '@koovela/platform-runtime';
import type { Redis } from 'ioredis';
import type { Kysely } from 'kysely';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { SCHEDULING_EXCHANGE } from '../domain.ts';
import { listAllTenantIdsFromSchemata, requestUuid } from '../events.ts';
import { recordSeriesSnapshot, seriesMaterializeDurationMs } from '../metrics.ts';
import { sharedRedis } from '../redis.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { recountNoShows, runLifecycleTick } from './lifecycle.ts';
import { listSeriesNeedingMaterialization, materializeSeries, type MaterializerDeps } from './materializer.ts';

/**
 * Gatilhos do materializador (spec 013, T008; research R3):
 * - job diário no `workers` que completa as 4 futuras de toda série ativa;
 * - consumidor que roda a série quando uma ocorrência é concluída, cancelada ou vira falta.
 */
const missingTable = (e: { code?: string }): boolean => e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR';

export function seriesMaterializeJob(
  spaces: () => SchedulingSpaces,
  ports: () => SchedulingPorts,
  getCache: () => FreeTimeCache,
  now: () => Date = () => new Date(),
  getRedis: () => Promise<Redis | null> = () => sharedRedis().catch(() => null),
): DomainJob {
  return {
    name: 'series-materialize',
    everyMs: 86_400_000,
    run: async (db) => {
      const started = Date.now();
      const tenantIds = await listAllTenantIdsFromSchemata(db);
      const sp = spaces();
      let total = 0;
      const snapshot = { active: 0, openConflicts: 0 };
      for (const tenantId of tenantIds) {
        const tenant = sp.tenant(tenantId);
        const ids = await listSeriesNeedingMaterialization(tenant, now()).catch((e: { code?: string }) => {
          if (missingTable(e)) return [] as string[];
          throw e;
        });
        const counts = await countSeriesSnapshot(tenant).catch((e: { code?: string }) => {
          if (missingTable(e)) return { active: 0, openConflicts: 0 };
          throw e;
        });
        snapshot.active += counts.active;
        snapshot.openConflicts += counts.openConflicts;
        for (const seriesId of ids) {
          const r = await materializeSeries(
            { tenant, projections: sp.projections, ports: ports(), getRedis, cache: getCache(), now },
            { tenantId, seriesId, correlationId: requestUuid(`series-job:${tenantId}:${seriesId}`) },
          );
          total += r.materialized + r.inConflict;
        }
      }
      recordSeriesSnapshot(snapshot);
      seriesMaterializeDurationMs.record(Date.now() - started);
      return total;
    },
  };
}

/** Séries ativas e vezes em conflito de um tenant, para o painel "Séries" (T041). */
async function countSeriesSnapshot(tenant: Kysely<SchedulingTenantDb>): Promise<{ active: number; openConflicts: number }> {
  const active = await tenant
    .selectFrom('scheduling_series')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('state', '=', 'active')
    .executeTakeFirst();
  const conflicts = await tenant
    .selectFrom('scheduling_series_occurrence')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('state', '=', 'in_conflict')
    .executeTakeFirst();
  return { active: Number(active?.n ?? 0), openConflicts: Number(conflicts?.n ?? 0) };
}

export const seriesRenewalTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: 'scheduling.series.renewal',
  bindings: [
    'scheduling.appointment.completed.v1',
    'scheduling.appointment.cancelled_by_consumer.v1',
    'scheduling.appointment.cancelled_by_business.v1',
    'scheduling.appointment.no_show.v1',
    'scheduling.series_occurrence.skipped.v1',
  ],
  dlq: 'scheduling.series.renewal.dlq',
};

export function seriesRenewalConsumer(spaces: () => SchedulingSpaces, ports: () => SchedulingPorts, getCache: () => FreeTimeCache) {
  return {
    topology: seriesRenewalTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      const d = (env.data ?? {}) as Record<string, unknown>;
      const sp = spaces();
      const tenant = sp.tenant(env.tenant_id);
      let seriesId = typeof d.series_id === 'string' ? d.series_id : undefined;
      if (!seriesId) {
        if (d.origin !== 'series' || typeof d.appointment_id !== 'string') return 'ignored';
        const occ = await tenant
          .selectFrom('scheduling_series_occurrence')
          .select('series_id')
          .where('appointment_id', '=', uuidToBin(d.appointment_id))
          .executeTakeFirst();
        if (!occ) return 'ignored';
        seriesId = binToUuid(occ.series_id);
      }
      const deps: MaterializerDeps = { tenant, projections: sp.projections, ports: ports(), getRedis: () => sharedRedis().catch(() => null), cache: getCache() };
      const correlationId = env.correlation_id ?? env.event_id;
      // Falta ou conclusão recontam as faltas seguidas (REQ-SER-043) antes de completar as futuras.
      if (env.event_type === 'scheduling.appointment.no_show.v1' || env.event_type === 'scheduling.appointment.completed.v1') {
        await recountNoShows(deps, { tenantId: env.tenant_id, seriesId, correlationId });
      }
      // Idempotente pela PK (series_id, sequence): reprocessar o evento não cria duplicata.
      await materializeSeries(deps, { tenantId: env.tenant_id, seriesId, correlationId });
      return 'applied';
    },
  };
}

/** Retomada no fim da pausa e fim natural das séries (spec 013, T028), de hora em hora no `workers`. */
export function seriesLifecycleJob(spaces: () => SchedulingSpaces, ports: () => SchedulingPorts, getCache: () => FreeTimeCache): DomainJob {
  return {
    name: 'series-lifecycle',
    everyMs: 3_600_000,
    run: async (db) => {
      const tenantIds = await listAllTenantIdsFromSchemata(db);
      const sp = spaces();
      let total = 0;
      for (const tenantId of tenantIds) {
        const deps: MaterializerDeps = { tenant: sp.tenant(tenantId), projections: sp.projections, ports: ports(), getRedis: () => sharedRedis().catch(() => null), cache: getCache() };
        const r = await runLifecycleTick(deps, { tenantId }).catch((e: { code?: string }) => {
          if (missingTable(e)) return { resumed: 0, finished: 0 };
          throw e;
        });
        total += r.resumed + r.finished;
      }
      return total;
    },
  };
}

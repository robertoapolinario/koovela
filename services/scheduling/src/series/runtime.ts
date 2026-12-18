import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { DomainJob } from '@koovela/platform-runtime';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { SCHEDULING_EXCHANGE } from '../domain.ts';
import { listTenantIdsFromSchemata, requestUuid } from '../events.ts';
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

export function seriesMaterializeJob(spaces: () => SchedulingSpaces, ports: () => SchedulingPorts, getCache: () => FreeTimeCache): DomainJob {
  return {
    name: 'series-materialize',
    everyMs: 86_400_000,
    run: async (db) => {
      const tenantIds = await listTenantIdsFromSchemata(200, 0, db);
      const sp = spaces();
      let total = 0;
      for (const tenantId of tenantIds) {
        const tenant = sp.tenant(tenantId);
        const ids = await listSeriesNeedingMaterialization(tenant, new Date()).catch((e: { code?: string }) => {
          if (missingTable(e)) return [] as string[];
          throw e;
        });
        for (const seriesId of ids) {
          const r = await materializeSeries(
            { tenant, projections: sp.projections, ports: ports(), getRedis: () => sharedRedis().catch(() => null), cache: getCache() },
            { tenantId, seriesId, correlationId: requestUuid(`series-job:${tenantId}:${seriesId}`) },
          );
          total += r.materialized + r.inConflict;
        }
      }
      return total;
    },
  };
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
      const tenantIds = await listTenantIdsFromSchemata(200, 0, db);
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

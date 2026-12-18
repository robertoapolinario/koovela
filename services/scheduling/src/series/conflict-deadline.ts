import type { DomainJob } from '@koovela/platform-runtime';
import { binToUuid } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';
import { listAllTenantIdsFromSchemata, requestUuid } from '../events.ts';
import { seriesOccurrencesTotal } from '../metrics.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { publishOccurrenceEvent } from './events.ts';

const missingTable = (e: { code?: string }): boolean => e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR';

/**
 * Prazo do conflito (spec 013, T019; REQ-SER-022): ocorrência `in_conflict` sem escolha até 24 h antes do
 * horário original vira `skipped` com `skip_reason = conflict_unresolved`, sem custo. O evento
 * `scheduling.series_occurrence.skipped.v1` leva o aviso (011) e faz o consumidor de renovação completar
 * as 4 futuras. Cada ocorrência muda na sua transação, só se ainda estiver em conflito (idempotente).
 */
export async function skipExpiredConflicts(tenant: Kysely<SchedulingTenantDb>, input: { readonly tenantId: string; readonly now: Date }): Promise<number> {
  const expired = await tenant
    .selectFrom('scheduling_series_occurrence')
    .select(['series_id', 'sequence', 'planned_start'])
    .where('state', '=', 'in_conflict')
    .where('conflict_deadline', '<=', input.now)
    .limit(500)
    .execute();

  let skipped = 0;
  for (const occ of expired) {
    const changed = await tenant.transaction().execute(async (trx) => {
      const r = await trx
        .updateTable('scheduling_series_occurrence')
        .set({ state: 'skipped', skip_reason: 'conflict_unresolved', updated_at: input.now })
        .where('series_id', '=', occ.series_id)
        .where('sequence', '=', occ.sequence)
        .where('state', '=', 'in_conflict')
        .executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) return false;
      const seriesId = binToUuid(occ.series_id);
      await publishOccurrenceEvent(
        trx,
        'scheduling.series_occurrence.skipped.v1',
        { seriesId, sequence: occ.sequence, appointmentId: null, plannedStart: new Date(occ.planned_start), reason: 'conflict_unresolved' },
        { tenantId: input.tenantId, correlationId: requestUuid(`series-deadline:${seriesId}:${occ.sequence}`), actor: { kind: 'system' } },
      );
      return true;
    });
    if (changed) {
      skipped += 1;
      seriesOccurrencesTotal.add(1, { outcome: 'skipped', reason: 'conflict_unresolved' });
    }
  }
  return skipped;
}

/** Job de hora em hora no `workers`. A escolha já é recusada depois do prazo; o job só registra a pulada e avisa. */
export function seriesConflictDeadlineJob(spaces: () => SchedulingSpaces): DomainJob {
  return {
    name: 'series-conflict-deadline',
    everyMs: 3_600_000,
    run: async (db) => {
      const tenantIds = await listAllTenantIdsFromSchemata(db);
      const sp = spaces();
      const now = new Date();
      let total = 0;
      for (const tenantId of tenantIds) {
        total += await skipExpiredConflicts(sp.tenant(tenantId), { tenantId, now }).catch((e: { code?: string }) => {
          if (missingTable(e)) return 0;
          throw e;
        });
      }
      return total;
    },
  };
}

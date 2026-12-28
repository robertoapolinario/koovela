import { addDaysIso, localDateIsoOf } from '@koovela/domain-time-grid';
import { createLogger } from '@koovela/platform-logger';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { DomainJob } from '@koovela/platform-runtime';
import type { Kysely } from 'kysely';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { enqueueSchedulingEvent, listTenantIdsFromSchemata } from '../events.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { computeAvailability } from './free-slots.ts';

const log = createLogger({ service: 'scheduling', level: 'info' });

export interface BranchAvailabilitySummary {
  readonly branch_id: string;
  readonly next_free_slot_at: string | null;
  readonly available_today: boolean;
  readonly available_tomorrow: boolean;
  readonly slots_next_7d: number;
}

/**
 * Calcula e publica `scheduling.availability_summary.changed.v1` por filial (T059), usado pelo
 * worker periódico/reativo para alimentar a vitrine pública da fase 2 sem PII.
 */
export async function publishBranchAvailabilitySummary(
  deps: {
    readonly tenant: Kysely<SchedulingTenantDb>;
    readonly ports: SchedulingPorts;
    readonly cache?: FreeTimeCache | undefined;
    readonly now?: (() => Date) | undefined;
  },
  input: {
    readonly tenantId: string;
    readonly branchId: string;
    readonly representativeItem: { readonly kind: 'service' | 'combo'; readonly id: string };
    readonly correlationId: string;
  },
): Promise<BranchAvailabilitySummary> {
  const now = deps.now?.() ?? new Date();
  const summaries = await deps.ports.tenancy.getBusinessesSummary({ tenantId: input.tenantId });
  let timezone = 'America/Sao_Paulo';
  for (const biz of summaries) {
    const br = biz.branches.find((b) => b.branch_id === input.branchId);
    if (br?.timezone) {
      timezone = br.timezone;
      break;
    }
  }
  const todayIso = localDateIsoOf(now, timezone);
  const tomorrowIso = addDaysIso(todayIso, 1);

  const avail = await computeAvailability(deps, {
    tenantId: input.tenantId,
    branchId: input.branchId,
    itemKind: input.representativeItem.kind,
    itemId: input.representativeItem.id,
    fromDateIso: todayIso,
    days: 7,
    mode: 'consumer',
  });

  let availableToday = false;
  let availableTomorrow = false;
  let slotsNext7d = 0;
  let nextFreeSlotAt: string | null = null;

  for (const d of avail.days) {
    if (d.starts.length > 0) {
      slotsNext7d += d.starts.length;
      if (!nextFreeSlotAt) nextFreeSlotAt = d.starts[0]!.start;
      if (d.date === todayIso) availableToday = true;
      if (d.date === tomorrowIso) availableTomorrow = true;
    }
  }

  const summary: BranchAvailabilitySummary = {
    branch_id: input.branchId,
    next_free_slot_at: nextFreeSlotAt,
    available_today: availableToday,
    available_tomorrow: availableTomorrow,
    slots_next_7d: slotsNext7d,
  };

  await enqueueSchedulingEvent(
    deps.tenant,
    'scheduling.availability_summary.changed.v1',
    { ...summary },
    { tenantId: input.tenantId, actorType: 'system', actorId: 'availability-summary', correlationId: input.correlationId },
  );

  return summary;
}

/**
 * Job periódico de resumo de disponibilidade por filial (T059): roda a cada 15 min no `workers`
 * e publica `scheduling.availability_summary.changed.v1` para filiais ativas com item representativo.
 * O erro de uma filial fica no log e não para as outras.
 */
export function availabilitySummaryJob(
  spaces: () => SchedulingSpaces,
  getPorts: () => SchedulingPorts,
  getCache: () => FreeTimeCache | undefined,
): DomainJob {
  return {
    name: 'availability-summary',
    everyMs: 900_000,
    run: async (db) => {
      const tenantIds = await listTenantIdsFromSchemata(200, 0, db);
      const sp = spaces();
      const ports = getPorts();
      const cache = getCache();
      let published = 0;

      for (const tenantId of tenantIds) {
        const tenant = sp.tenant(tenantId);
        const businesses = await ports.tenancy.getBusinessesSummary({ tenantId }).catch(() => []);
        for (const biz of businesses) {
          if (biz.state && biz.state !== 'published') continue;
          for (const branch of biz.branches) {
            if (branch.state && branch.state !== 'active') continue;
            try {
              const latest = await tenant
                .selectFrom('scheduling_appointment')
                .select(['item_kind', 'item_id'])
                .where('branch_id', '=', uuidToBin(branch.branch_id))
                .orderBy('created_at', 'desc')
                .limit(1)
                .executeTakeFirst()
                .catch((e: { code?: string }) => {
                  if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return undefined;
                  throw e;
                });
              if (!latest) continue;

              await publishBranchAvailabilitySummary(
                { tenant, ports, cache },
                {
                  tenantId,
                  branchId: branch.branch_id,
                  representativeItem: { kind: latest.item_kind, id: binToUuid(latest.item_id) },
                  correlationId: newId(),
                },
              );
              published += 1;
            } catch (err) {
              // Um item sem versão no dia (ou outra falha da filial) não deixa as demais sem resumo.
              log.warn({ err, tenant_id: tenantId, branch_id: branch.branch_id }, 'resumo de disponibilidade falhou na filial');
            }
          }
        }
      }
      return published;
    },
  };
}

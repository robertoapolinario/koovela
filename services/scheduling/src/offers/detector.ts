import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { Kysely } from 'kysely';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingGlobalDb } from '../db.ts';
import { SCHEDULING_EXCHANGE, WORKFORCE_EXCHANGE } from '../domain.ts';
import { listAllTenantIdsFromSchemata } from '../events.ts';
import { recordOfferDelay } from '../metrics.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { firstDelivery } from '../waitlist/runtime.ts';
import { expireOffers, recordOpening, runDueRounds, type FreedRange } from './rounds.ts';

const UUID = /^[0-9a-f-]{36}$/i;

export const slotFreedTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: 'scheduling.waitlist.slot_freed',
  bindings: [
    'scheduling.occupation.released.v1',
    'scheduling.hold.released.v1',
    'scheduling.hold.expired.v1',
    'scheduling.policy.slot_freed_late.v1',
    // Dispensou a vaga: a rodada seguinte não precisa esperar o prazo (D61).
    'scheduling.slot_offer.declined.v1',
  ],
  dlq: 'scheduling.waitlist.slot_freed.dlq',
};

export const availabilityChangedTopology: Topology = {
  exchange: WORKFORCE_EXCHANGE,
  queue: 'scheduling.waitlist.availability_changed',
  bindings: ['workforce.availability.changed.v1'],
  dlq: 'scheduling.waitlist.availability_changed.dlq',
};

export interface OffersRuntimeDeps {
  readonly spaces: () => SchedulingSpaces;
  readonly ports: () => SchedulingPorts;
  readonly cache?: (() => FreeTimeCache) | undefined;
  /** Liberação da fila (flag `scheduling.waitlist`), já com o snapshot lido. */
  readonly released: (tenantId: string) => Promise<boolean>;
  readonly now?: (() => Date) | undefined;
}

/** Profissional, filial e intervalo do evento; os nomes dos campos mudam conforme a origem. */
export function freedRangeOf(data: unknown): FreedRange | null {
  const d = (data ?? {}) as Record<string, unknown>;
  const text = (...names: string[]) => names.map((n) => d[n]).find((v): v is string => typeof v === 'string');
  const branchId = text('branch_id');
  const professionalId = text('professional_id');
  const from = new Date(text('protected_start', 'start_at', 'from') ?? '');
  const to = new Date(text('protected_end', 'end_at', 'to') ?? '');
  if (!branchId || !professionalId || !UUID.test(branchId) || !UUID.test(professionalId) || !(from < to)) return null;
  return { branchId, professionalId, from, to };
}

/** Horário que ficou livre (REQ-FIL-010): anota a vaga e já faz a primeira rodada (REQ-FIL-062, até 1 minuto). */
export function slotFreedConsumers(deps: OffersRuntimeDeps) {
  const handle = async (_db: unknown, env: Envelope): Promise<string> => {
    const freed = freedRangeOf(env.data);
    const tenantId = env.tenant_id;
    if (!tenantId || !freed || !(await deps.released(tenantId))) return 'ignored';
    const now = deps.now?.() ?? new Date();
    const tenant = deps.spaces().tenant(tenantId);
    const recorded = await tenant.transaction().execute(async (trx) => {
      if (!(await firstDelivery(trx, 'scheduling.waitlist.slot_freed', env.event_id))) return null;
      return recordOpening(trx, freed, now);
    });
    if (recorded === null) return 'duplicate';
    if (!recorded) return 'no_queue';
    // Se a rodada falhar, a vaga continua anotada e a tarefa periódica a refaz.
    const invited = await runDueRounds({ tenant, ports: deps.ports(), cache: deps.cache?.(), now: deps.now }, tenantId).catch(() => 0);
    if (invited > 0 && env.event_type !== 'scheduling.slot_offer.declined.v1') recordOfferDelay(env.occurred_at, deps.now?.() ?? new Date());
    return 'applied';
  };
  return [
    { topology: slotFreedTopology, handle },
    { topology: availabilityChangedTopology, handle },
  ];
}

/** A cada 30 s: vence as ofertas fora do prazo e abre as rodadas seguintes. */
export function offerRoundsJob(deps: OffersRuntimeDeps) {
  return {
    name: 'waitlist-offer-rounds',
    everyMs: 30_000,
    async run(db: Kysely<SchedulingGlobalDb>): Promise<number> {
      let total = 0;
      for (const tenantId of await listAllTenantIdsFromSchemata(db)) {
        const tenant = deps.spaces().tenant(tenantId);
        try {
          // Com a função desligada, o que já saiu ainda vence, mas nada novo é oferecido.
          total += (await deps.released(tenantId))
            ? await runDueRounds({ tenant, ports: deps.ports(), cache: deps.cache?.(), now: deps.now }, tenantId)
            : await expireOffers({ tenant, now: deps.now }, tenantId);
        } catch (e) {
          const code = (e as { code?: string }).code;
          if (code !== 'ER_NO_SUCH_TABLE' && code !== 'ER_BAD_DB_ERROR') throw e;
        }
      }
      return total;
    },
  };
}

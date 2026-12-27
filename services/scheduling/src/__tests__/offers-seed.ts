import { newId, type Envelope } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { OfferDeps } from '../offers/accept.ts';
import { slotFreedConsumers } from '../offers/detector.ts';
import type { RoundsDeps } from '../offers/rounds.ts';
import { joinWaitlist } from '../waitlist/entry.ts';
import type { SchedulingEnv } from './scheduling-env.ts';
import { FREE_STARTS, openSchedule, seedWaitlist, type WaitlistSeed } from './waitlist-seed.ts';

export interface OfferSeed extends WaitlistSeed {
  /** Quem está na fila, por ordem de chegada. */
  readonly queue: readonly { readonly entryId: string; readonly consumerId: string }[];
  readonly clock: { now: Date };
  readonly rounds: RoundsDeps;
  readonly offerDeps: OfferDeps;
  /** Entrega o evento de horário liberado ao `workers`. */
  freed(over?: { readonly type?: string; readonly from?: string; readonly to?: string; readonly eventId?: string }): Promise<string>;
  offers(): Promise<{ readonly consumerId: string; readonly state: string; readonly round: number; readonly start: string; readonly offerId: string; readonly group: string; readonly expires: string }[]>;
  events(type: string): Promise<Record<string, unknown>[]>;
}

/** Segunda, 3 de agosto, 10 h em São Paulo: fora do silêncio, com a vaga às 14 h. */
export const OFFER_NOW = new Date('2026-08-03T13:00:00.000Z');

/** Negócio com a Ana livre só das 14h às 14h30 (ou o intervalo pedido) e `waiting` pessoas na fila. */
export async function seedOffers(env: SchedulingEnv, waiting: number, opts: { readonly until?: string; readonly tenantId?: string } = {}): Promise<OfferSeed> {
  const s = await seedWaitlist(env, opts.tenantId);
  await openSchedule(env, s);
  env.state.workIntervalsByProBranch.set(`${s.proId}:${s.branchId}`, { version: 'v1', intervals: [{ start: FREE_STARTS[0], end: opts.until ?? FREE_STARTS[1] }] });
  const queue: { entryId: string; consumerId: string }[] = [];
  for (let i = 0; i < waiting; i += 1) {
    const consumerId = newId();
    const { entry_id: entryId } = await joinWaitlist({ ...s.deps, now: () => new Date(Date.parse('2026-08-01T10:00:00Z') + i * 60_000) }, s.join({ consumerId }));
    queue.push({ entryId, consumerId });
  }
  const clock = { now: OFFER_NOW };
  const now = () => clock.now;
  const { tenant, ports } = s.deps;
  const [consumer] = slotFreedConsumers({ spaces: () => env.spaces, ports: () => ports, released: async () => true, now });
  return {
    ...s,
    queue,
    clock,
    rounds: { tenant, ports, now },
    offerDeps: { tenant, projections: env.spaces.projections, ports, getRedis: async () => env.redis, now },
    freed: ({ type = 'scheduling.occupation.released.v1', from = FREE_STARTS[0], to = opts.until ?? FREE_STARTS[1], eventId = newId() } = {}) =>
      consumer!.handle(null, {
        event_id: eventId,
        event_type: type,
        tenant_id: s.tenantId,
        correlation_id: newId(),
        occurred_at: clock.now.toISOString(),
        data: { professional_id: s.proId, branch_id: s.branchId, protected_start: from, protected_end: to },
      } as unknown as Envelope),
    async offers() {
      const rows = await tenant.selectFrom('scheduling_slot_offer').selectAll().orderBy('round').orderBy('start_at').execute();
      const order = new Map(queue.map((q, i) => [uuidToBin(q.consumerId).toString('hex'), i]));
      const of = (b: Buffer) => queue[order.get(b.toString('hex')) ?? -1]?.consumerId ?? '?';
      return rows
        .sort((a, b) => a.round - b.round || order.get(a.consumer_id.toString('hex'))! - order.get(b.consumer_id.toString('hex'))! || a.start_at.getTime() - b.start_at.getTime())
        .map((r) => ({
          consumerId: of(r.consumer_id),
          state: r.state,
          round: r.round,
          start: new Date(r.start_at).toISOString(),
          offerId: r.offer_id.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'),
          group: r.offer_group_id.toString('hex'),
          expires: new Date(r.expires_at).toISOString(),
        }));
    },
    async events(type) {
      const rows = await tenant.selectFrom('scheduling_outbox').select(['event_type', 'payload']).execute();
      return rows.filter((r) => r.event_type === type).map((r) => ((typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { data: Record<string, unknown> }).data);
    },
  };
}

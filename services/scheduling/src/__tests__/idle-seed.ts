import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { OfferChannel } from '@koovela/platform-crypto';
import type { AppointmentOrigin } from '../db.ts';
import { currentIdleLimits } from '../idle/limits.ts';
import { saveIdleRule, type IdleRulePatch } from '../idle/rule.ts';
import { scanTenant, type IdleScanDeps } from '../idle/scanner.ts';
import { seedOffers, type OfferSeed } from './offers-seed.ts';
import { ownerCaller, type SchedulingEnv } from './scheduling-env.ts';
import type { WaitlistSeed } from './waitlist-seed.ts';

const DAY = 86_400_000;

/** Consentimento já dado pelo consumidor (US5). */
export async function optIn(s: WaitlistSeed, consumerId: string, channels: readonly OfferChannel[] = ['push']): Promise<void> {
  const at = new Date('2026-07-01T12:00:00.000Z');
  await s.deps.tenant
    .insertInto('scheduling_offer_optin')
    .values(channels.map((channel) => ({ consumer_id: uuidToBin(consumerId), business_id: uuidToBin(s.businessId), channel, text_version: 'offers-confirmation-1', device: 'consumer_app' as const, opted_in_at: at, opted_out_at: null })))
    .execute();
}

/** Agendamento gravado direto, sem ocupar a agenda. */
export async function addAppointment(
  s: WaitlistSeed,
  consumerId: string,
  over: { readonly start: Date; readonly state: 'CONCLUIDO' | 'CONFIRMADO' | 'CANCELADO_USUARIO'; readonly proId?: string; readonly itemId?: string; readonly branchId?: string; readonly frozen?: object; readonly origin?: AppointmentOrigin },
): Promise<string> {
  const id = newId();
  await s.deps.tenant
    .insertInto('scheduling_appointment')
    .values({
      appointment_id: uuidToBin(id), business_id: uuidToBin(s.businessId), branch_id: uuidToBin(over.branchId ?? s.branchId), consumer_id: uuidToBin(consumerId), subject_id: null, professional_id: uuidToBin(over.proId ?? s.proId),
      item_kind: 'service', item_id: uuidToBin(over.itemId ?? s.itemId), start_at: over.start, end_at: new Date(over.start.getTime() + 30 * 60_000), timezone: 'America/Sao_Paulo', state: over.state, origin_ref: null,
      origin: over.origin ?? 'direct', channel: 'consumer_app', consumer_chose_professional: true, note: null, occupancy_id: null, rescheduled_from_id: null, price_snapshot_cents: 8000n, currency: 'BRL', gift_card_id: null, campaign_id: null,
      loyalty_redemption_id: null, final_amount_cents: null, frozen: JSON.stringify(over.frozen ?? {}), checked_in_at: null, checked_out_at: null, created_by: uuidToBin(consumerId),
    })
    .execute();
  return id;
}

export interface IdleSeed extends OfferSeed {
  /** Clientes com consentimento e atendimento concluído, do mais recente ao mais antigo. */
  readonly visitors: readonly string[];
  rule(patch?: Partial<IdleRulePatch>): Promise<void>;
  scan(over?: Partial<IdleScanDeps>): Promise<number>;
  /** Ofertas de horário ocioso, na ordem em que saíram. */
  // eslint-disable-next-line koovela/no-number-money -- centavos lidos do banco só para comparar
  idleOffers(): Promise<{ readonly offerId: string; readonly consumerId: string; readonly state: string; readonly start: string; readonly expires: string; readonly price: number }[]>;
}

/** Agenda da Ana livre das 14h às 14h30 de hoje, `visitors` clientes atendidos ontem, anteontem… e a regra de 20% ligada. */
export async function seedIdle(env: SchedulingEnv, visitors: number, opts: { readonly waiting?: number; readonly until?: string } = {}): Promise<IdleSeed> {
  const s = await seedOffers(env, opts.waiting ?? 0, opts.until ? { until: opts.until } : {});
  const people = Array.from({ length: visitors }, () => newId());
  for (const [i, id] of people.entries()) {
    await optIn(s, id);
    await addAppointment(s, id, { state: 'CONCLUIDO', start: new Date(s.clock.now.getTime() - (i + 1) * DAY) });
  }
  const now = () => s.clock.now;
  const { tenant, ports } = s.deps;
  const uuid = (b: Buffer) => b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  const seed: IdleSeed = {
    ...s,
    visitors: people,
    async rule(patch = {}) {
      await saveIdleRule({ tenant, platform: env.spaces.platform, ports, now }, ownerCaller(s.tenantId), s.businessId, { enabled: true, discount_bps: 2000, ...patch });
    },
    async scan(over = {}) {
      return scanTenant({ tenant, ports, now, waitlistOn: true, ...over }, s.tenantId, await currentIdleLimits(env.spaces.platform));
    },
    async idleOffers() {
      const rows = await tenant.selectFrom('scheduling_slot_offer').selectAll().where('kind', '=', 'idle').orderBy('offer_id').execute();
      return rows.map((r) => ({ offerId: uuid(r.offer_id), consumerId: uuid(r.consumer_id), state: r.state, start: new Date(r.start_at).toISOString(), expires: new Date(r.expires_at).toISOString(), price: Number(r.price_cents) }));
    },
  };
  await seed.rule();
  return seed;
}

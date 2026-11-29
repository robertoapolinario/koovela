import type { Transaction } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityDb } from '../db.ts';
import { publish } from '../events.ts';

/**
 * Primeiro login de um consumidor pelo app (spec 003, T093): publica `identity.consumer.app_first_seen.v1`
 * uma única vez (marca `identity_consumer.app_first_seen_at`), sem PII, para a taxa de instalação e o
 * web → app do BI (023). O canal do primeiro agendamento vem da 009; até lá, `none`.
 */
export type FirstBookingChannel = 'web' | 'app' | 'none';
export interface FirstBooking {
  channelOf(consumerId: string): Promise<FirstBookingChannel>;
}
export const noBookingsYet: FirstBooking = { channelOf: async () => 'none' };

export async function markAppFirstSeenIn(trx: Transaction<IdentityDb>, consumerId: string, now: Date, bookings: FirstBooking = noBookingsYet): Promise<boolean> {
  const r = await trx.updateTable('identity_consumer').set({ app_first_seen_at: now }).where('consumer_id', '=', uuidToBin(consumerId)).where('app_first_seen_at', 'is', null).executeTakeFirst();
  if (Number(r.numUpdatedRows) !== 1) return false;
  await publish(trx, 'identity.consumer.app_first_seen.v1', { consumer_id: consumerId, first_booking_channel: await bookings.channelOf(consumerId), first_seen_on: now.toISOString().slice(0, 10) }, { correlationId: newId() });
  return true;
}

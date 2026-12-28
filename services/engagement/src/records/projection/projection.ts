import { sql } from 'kysely';
import type { Envelope } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { z } from 'zod';
import { applyOnce } from '../../events/once.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';

const CONSUMER = 'engagement.records_projection';

const apptData = z.object({
  business_id: z.uuid(),
  branch_id: z.uuid(),
  consumer_id: z.uuid(),
});

const paymentData = z.object({
  business_id: z.uuid(),
  branch_id: z.uuid(),
  consumer_id: z.uuid(),
  amount_cents: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]),
});

const seriesData = z.object({
  business_id: z.uuid(),
  branch_id: z.uuid(),
  consumer_id: z.uuid(),
});

const reviewData = z.object({
  business_id: z.uuid(),
  branch_id: z.uuid(),
  consumer_id: z.uuid(),
});

const alertData = z.object({
  business_id: z.uuid(),
  consumer_id: z.uuid(),
  action: z.enum(['created', 'deactivated']),
});

/**
 * Projeção `engagement_records_summary` alimentada pelos eventos reais de 009, 012, 013, 016 e 020
 * (spec 020 US5, T031; REQ-ANO-042). Pontos aguardam a spec 015.
 */
export async function applyRecordsEvent(spaces: EngagementSpaces, env: Envelope): Promise<boolean> {
  if (!env.tenant_id) return false;
  const now = new Date(env.occurred_at);
  const ensureSummary = async (
    trx: Parameters<Parameters<typeof applyOnce>[2]>[0],
    businessId: string,
    branchId: string,
    consumerId: string,
  ) => {
    await trx
      .insertInto('engagement_records_summary')
      .ignore()
      .values({
        business_id: uuidToBin(businessId),
        branch_id: uuidToBin(branchId),
        consumer_id: uuidToBin(consumerId),
        last_visit_at: null,
        last_visit_any_branch_at: null,
        visits_12m: 0,
        spend_12m_cents: 0n,
        no_shows_12m: 0,
        active_series: 0,
        package_balances: 0,
        reviews_count: 0,
        has_active_alert: false,
        updated_at: now,
      })
      .execute();
  };

  if (env.event_type === 'scheduling.appointment.completed.v1') {
    const d = apptData.parse(env.data);
    return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, async (trx) => {
      await ensureSummary(trx, d.business_id, d.branch_id, d.consumer_id);
      await trx
        .updateTable('engagement_records_summary')
        .set({
          visits_12m: sql`visits_12m + 1`,
          last_visit_at: now,
          last_visit_any_branch_at: now,
          updated_at: now,
        })
        .where('business_id', '=', uuidToBin(d.business_id))
        .where('branch_id', '=', uuidToBin(d.branch_id))
        .where('consumer_id', '=', uuidToBin(d.consumer_id))
        .execute();
      await trx
        .updateTable('engagement_records_summary')
        .set({ last_visit_any_branch_at: now, updated_at: now })
        .where('business_id', '=', uuidToBin(d.business_id))
        .where('consumer_id', '=', uuidToBin(d.consumer_id))
        .execute();
    });
  }

  if (env.event_type === 'scheduling.appointment.no_show.v1') {
    const d = apptData.parse(env.data);
    return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, async (trx) => {
      await ensureSummary(trx, d.business_id, d.branch_id, d.consumer_id);
      await trx
        .updateTable('engagement_records_summary')
        .set({ no_shows_12m: sql`no_shows_12m + 1`, updated_at: now })
        .where('business_id', '=', uuidToBin(d.business_id))
        .where('branch_id', '=', uuidToBin(d.branch_id))
        .where('consumer_id', '=', uuidToBin(d.consumer_id))
        .execute();
    });
  }

  if (env.event_type === 'payments.payment.succeeded.v1') {
    const d = paymentData.parse(env.data);
    const cents = BigInt(d.amount_cents);
    return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, async (trx) => {
      await ensureSummary(trx, d.business_id, d.branch_id, d.consumer_id);
      await trx
        .updateTable('engagement_records_summary')
        .set({ spend_12m_cents: sql`spend_12m_cents + ${cents}`, updated_at: now })
        .where('business_id', '=', uuidToBin(d.business_id))
        .where('branch_id', '=', uuidToBin(d.branch_id))
        .where('consumer_id', '=', uuidToBin(d.consumer_id))
        .execute();
    });
  }

  if (env.event_type === 'scheduling.series.created.v1') {
    const d = seriesData.parse(env.data);
    return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, async (trx) => {
      await ensureSummary(trx, d.business_id, d.branch_id, d.consumer_id);
      await trx
        .updateTable('engagement_records_summary')
        .set({ active_series: sql`active_series + 1`, updated_at: now })
        .where('business_id', '=', uuidToBin(d.business_id))
        .where('branch_id', '=', uuidToBin(d.branch_id))
        .where('consumer_id', '=', uuidToBin(d.consumer_id))
        .execute();
    });
  }

  if (env.event_type === 'scheduling.series.cancelled.v1') {
    const d = seriesData.parse(env.data);
    return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, async (trx) => {
      await ensureSummary(trx, d.business_id, d.branch_id, d.consumer_id);
      await trx
        .updateTable('engagement_records_summary')
        .set({ active_series: sql`GREATEST(active_series - 1, 0)`, updated_at: now })
        .where('business_id', '=', uuidToBin(d.business_id))
        .where('branch_id', '=', uuidToBin(d.branch_id))
        .where('consumer_id', '=', uuidToBin(d.consumer_id))
        .execute();
    });
  }

  if (env.event_type === 'engagement.review.submitted.v1') {
    const d = reviewData.parse(env.data);
    return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, async (trx) => {
      await ensureSummary(trx, d.business_id, d.branch_id, d.consumer_id);
      await trx
        .updateTable('engagement_records_summary')
        .set({ reviews_count: sql`reviews_count + 1`, updated_at: now })
        .where('business_id', '=', uuidToBin(d.business_id))
        .where('branch_id', '=', uuidToBin(d.branch_id))
        .where('consumer_id', '=', uuidToBin(d.consumer_id))
        .execute();
    });
  }

  if (env.event_type === 'engagement.care_alert.changed.v1') {
    const d = alertData.parse(env.data);
    return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, async (trx) => {
      const hasActive = d.action === 'created';
      await trx
        .updateTable('engagement_records_summary')
        .set({ has_active_alert: hasActive, updated_at: now })
        .where('business_id', '=', uuidToBin(d.business_id))
        .where('consumer_id', '=', uuidToBin(d.consumer_id))
        .execute();
    });
  }

  return false;
}

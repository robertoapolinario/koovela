import type { Transaction } from 'kysely';
import { createLogger } from '@koovela/platform-logger';
import type { DomainJob } from '@koovela/platform-runtime';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { EngagementTenantDb } from '../../db.ts';
import type { Enabled } from '../../release-flag.ts';
import { listTenantIds, type EngagementSpaces } from '../../tenant-db.ts';
import { enqueueReviewRequest, isMissingSchema } from '../events.ts';
import { COMPLETED, REMINDER_DELAY_MS, REQUEST_DELAY_MS, REVIEW_WINDOW_MS, SERIES_REQUEST_EVERY } from '../rules.ts';

const log = createLogger({ service: 'engagement', level: 'info' });
const BATCH = 100;

type Trx = Transaction<EngagementTenantDb>;

/** Agenda o pedido 2 h depois da conclusão (REQ-AVA-002). Em série, só a cada 5 ocorrências concluídas (REQ-AVA-005). */
export async function scheduleRequest(trx: Trx, a: { readonly appointmentId: string; readonly consumerId: string; readonly completedAt: Date }): Promise<void> {
  const appointmentId = uuidToBin(a.appointmentId);
  if (!(await isSeriesTurn(trx, appointmentId))) return;
  await trx
    .insertInto('engagement_review_request')
    .ignore()
    .values({ appointment_id: appointmentId, consumer_id: uuidToBin(a.consumerId), next_at: new Date(a.completedAt.getTime() + REQUEST_DELAY_MS) })
    .execute();
}

async function isSeriesTurn(trx: Trx, appointmentId: Buffer): Promise<boolean> {
  const own = await trx.selectFrom('engagement_series_occurrence').select('series_id').where('appointment_id', '=', appointmentId).executeTakeFirst();
  if (!own) return true;
  // As linhas da série ficam travadas: duas conclusões ao mesmo tempo contam uma depois da outra.
  const occurrences = await trx.selectFrom('engagement_series_occurrence').select('appointment_id').where('series_id', '=', own.series_id).forUpdate().execute();
  const { done } = await trx
    .selectFrom('engagement_appointment_ref')
    .select((eb) => eb.fn.countAll<number>().as('done'))
    .where('appointment_id', 'in', occurrences.map((o) => o.appointment_id))
    .where('state', '=', COMPLETED)
    .executeTakeFirstOrThrow();
  return Number(done) % SERIES_REQUEST_EVERY === 0;
}

export async function cancelRequest(trx: Trx, appointmentId: string): Promise<void> {
  await trx.updateTable('engagement_review_request').set({ stage: 'done' }).where('appointment_id', '=', uuidToBin(appointmentId)).execute();
}

/** Um lote de pedidos vencidos do tenant. Cada passo sai uma vez só, com qualquer número de `workers`. */
export async function sendDueRequests(spaces: EngagementSpaces, tenantId: string, enabled: boolean, now: Date): Promise<{ readonly handled: number; readonly sent: number }> {
  return spaces.tenant(tenantId).transaction().execute(async (trx) => {
    const due = await trx
      .selectFrom('engagement_review_request')
      .select(['appointment_id', 'consumer_id', 'stage'])
      .where('stage', '!=', 'done')
      .where('next_at', '<=', now)
      .orderBy('next_at')
      .limit(BATCH)
      .forUpdate()
      .skipLocked()
      .execute();
    if (due.length === 0) return { handled: 0, sent: 0 };

    const ids = due.map((r) => r.appointment_id);
    const refs = await trx.selectFrom('engagement_appointment_ref').select(['appointment_id', 'state', 'completed_at']).where('appointment_id', 'in', ids).execute();
    const reviewed = new Set((await trx.selectFrom('engagement_review').select('appointment_id').where('appointment_id', 'in', ids).execute()).map((r) => binToUuid(r.appointment_id)));
    const completedAt = new Map(refs.filter((r) => r.state === COMPLETED).map((r) => [binToUuid(r.appointment_id), r.completed_at]));

    let sent = 0;
    for (const r of due) {
      const appointmentId = binToUuid(r.appointment_id);
      const completed = completedAt.get(appointmentId);
      // Com a função desligada o pedido é descartado: ligá-la depois não dispara pedidos atrasados.
      const useful = enabled && completed && !reviewed.has(appointmentId) && now.getTime() < completed.getTime() + REVIEW_WINDOW_MS;
      if (useful) {
        await enqueueReviewRequest(trx, tenantId, { appointmentId, consumerId: binToUuid(r.consumer_id), reminder: r.stage === 'reminder' });
        sent += 1;
      }
      const reminderAt = useful && r.stage === 'request' ? new Date(completed.getTime() + REMINDER_DELAY_MS) : null;
      // Depois de uma parada longa, o pedido que já saiu atrasado não ganha um lembrete em seguida.
      const next = reminderAt && reminderAt > now ? { stage: 'reminder' as const, next_at: reminderAt } : { stage: 'done' as const };
      await trx.updateTable('engagement_review_request').set(next).where('appointment_id', '=', r.appointment_id).execute();
    }
    return { handled: due.length, sent };
  });
}

/** Pedidos e lembretes vencidos de todos os tenants, a cada minuto. */
export function reviewRequestsJob(deps: { readonly spaces: () => EngagementSpaces; readonly enabled: () => Promise<Enabled>; readonly now?: () => Date }): DomainJob {
  return {
    name: 'review-requests',
    everyMs: 60_000,
    run: async (db) => {
      const isEnabled = await deps.enabled();
      const now = deps.now?.() ?? new Date();
      let total = 0;
      for (const tenantId of await listTenantIds(db)) {
        try {
          for (;;) {
            const { handled, sent } = await sendDueRequests(deps.spaces(), tenantId, isEnabled(tenantId), now);
            total += sent;
            if (handled < BATCH) break;
          }
        } catch (err) {
          if (!isMissingSchema(err)) log.warn({ err, tenant_id: tenantId }, 'pedidos de avaliação falharam no tenant');
        }
      }
      return total;
    },
  };
}

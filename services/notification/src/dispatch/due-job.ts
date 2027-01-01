import type { Kysely } from 'kysely';
import { createLogger } from '@koovela/platform-logger';
import type { DomainJob } from '@koovela/platform-runtime';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { NotificationTenantDb } from '../db.ts';
import { dueMessageIds, queueMessage, recoverStuck } from '../messages/messages.ts';
import { primeAlertMetrics } from '../metrics.ts';
import { listTenantIds } from '../tenant-db.ts';
import { deliverMessage, type DeliverDeps } from './deliver.ts';

const log = createLogger({ service: 'notification', level: 'info' });

const BATCH = 100;
const PARALLEL = 5;

/** Transforma os lembretes vencidos em avisos na fila. Um lembrete vira aviso uma vez só, com qualquer número de `workers`. */
export async function queueDueReminders(db: Kysely<NotificationTenantDb>, now: Date): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const due = await trx
      .selectFrom('notification_scheduled_reminder')
      .select(['id', 'appointment_id', 'consumer_id'])
      .where('state', '=', 'pending')
      .where('due_at', '<=', now)
      .orderBy('due_at')
      .limit(BATCH)
      .forUpdate()
      .skipLocked()
      .execute();
    if (due.length === 0) return 0;
    const refs = await trx
      .selectFrom('notification_appointment_ref')
      .select(['appointment_id', 'start_at'])
      .where('appointment_id', 'in', due.map((r) => r.appointment_id))
      .execute();
    const startOf = new Map(refs.map((r) => [binToUuid(r.appointment_id), r.start_at]));
    let queued = 0;
    for (const r of due) {
      const appointmentId = binToUuid(r.appointment_id);
      const start = startOf.get(appointmentId);
      // Depois de uma parada longa, lembrar de um horário que já passou só confunde.
      const useful = start !== undefined && start > now;
      if (useful) {
        await queueMessage(trx, {
          key: `reminder:${binToUuid(r.id)}`,
          typeCode: 'appointment_reminder',
          consumerId: binToUuid(r.consumer_id),
          appointmentId,
          context: { valid_states: ['CONFIRMADO'] },
        });
        queued += 1;
      }
      await trx.updateTable('notification_scheduled_reminder').set({ state: useful ? 'sent' : 'cancelled' }).where('id', '=', uuidToBin(binToUuid(r.id))).execute();
    }
    return queued;
  });
}

/** Uma rodada no tenant: recupera o que ficou preso, enfileira os lembretes vencidos e envia o que está na fila. */
export async function dispatchDue(deps: DeliverDeps, tenantId: string): Promise<number> {
  const now = () => deps.now?.() ?? new Date();
  const db = deps.spaces.tenant(tenantId);
  await recoverStuck(db, now());
  while ((await queueDueReminders(db, now())) === BATCH);
  let sent = 0;
  for (;;) {
    const ids = await dueMessageIds(db, now(), BATCH);
    for (let i = 0; i < ids.length; i += PARALLEL) {
      const results = await Promise.allSettled(ids.slice(i, i + PARALLEL).map((id) => deliverMessage(deps, tenantId, id)));
      for (const r of results) {
        if (r.status === 'rejected') throw r.reason;
        if (r.value === 'sent' || r.value === 'inbox_only') sent += 1;
      }
    }
    if (ids.length < BATCH) return sent;
  }
}

/** Lembretes (REQ-NOT-014), novas tentativas e avisos de processo que caiu, a cada 30 s. */
export function dispatchDueJob(deps: () => DeliverDeps): DomainJob {
  return {
    name: 'dispatch-due',
    everyMs: 30_000,
    run: async (db) => {
      primeAlertMetrics();
      const d = deps();
      let total = 0;
      for (const tenantId of await listTenantIds(db)) {
        try {
          total += await dispatchDue(d, tenantId);
        } catch (err) {
          // Tenant ainda sem a migração do domínio fica para a próxima; o erro de um não para os outros.
          if (!['ER_NO_SUCH_TABLE', 'ER_BAD_DB_ERROR'].includes((err as { code?: string }).code ?? '')) log.warn({ err, tenant_id: tenantId }, 'rodada de avisos falhou no tenant');
        }
      }
      return total;
    },
  };
}

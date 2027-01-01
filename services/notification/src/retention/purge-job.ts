import type { Kysely } from 'kysely';
import { createLogger } from '@koovela/platform-logger';
import type { DomainJob } from '@koovela/platform-runtime';
import { NOTIFICATION_RETENTION } from '../../seeds/retention.ts';
import type { NotificationTenantDb } from '../db.ts';
import { recordPurged } from '../metrics.ts';
import { listTenantIds, type NotificationSpaces } from '../tenant-db.ts';
import { applyNotificationRetention, type PurgeStore, type RetentionRule } from './purge.ts';

const log = createLogger({ service: 'notification', level: 'info' });
const DAY_MS = 86_400_000;
/** O link vale até 24 h depois do atendimento (REQ-NOT-020), e o prazo conta do atendimento. */
const LINK_VALID_MS = DAY_MS;

/** O que fica no schema de cada tenant; o resto está nas tabelas da plataforma. */
const TENANT_CATEGORIES: readonly RetentionRule['category'][] = ['delivery_logs', 'manage_link_usage'];

const count = (r: { readonly numDeletedRows: bigint }): number => Number(r.numDeletedRows);

function globalStore(db: NotificationSpaces['global']): PurgeStore {
  return {
    async purgeCategory(category, cutoff, batchSize) {
      if (category === 'inbox_content') return count(await db.deleteFrom('notification_inbox_item').where('created_at', '<', cutoff).limit(batchSize).executeTakeFirstOrThrow());
      if (category === 'invalid_push_tokens') {
        return count(await db.deleteFrom('notification_destination').where('state', '=', 'suspended').where('channel', 'in', ['push', 'browser']).where('updated_at', '<', cutoff).limit(batchSize).executeTakeFirstOrThrow());
      }
      return 0;
    },
  };
}

function tenantStore(db: Kysely<NotificationTenantDb>): PurgeStore {
  return {
    async purgeCategory(category, cutoff, batchSize) {
      if (category === 'manage_link_usage') {
        return count(await db.deleteFrom('notification_manage_link').where('expires_at', '<', new Date(cutoff.getTime() + LINK_VALID_MS)).limit(batchSize).executeTakeFirstOrThrow());
      }
      if (category !== 'delivery_logs') return 0;
      const deliveries = count(await db.deleteFrom('notification_delivery').where('created_at', '<', cutoff).limit(batchSize).executeTakeFirstOrThrow());
      if (deliveries === batchSize) return deliveries;
      // A mensagem só sai depois de todas as entregas dela, e nunca enquanto ainda pode ser enviada.
      const messages = count(
        await db
          .deleteFrom('notification_message')
          .where('created_at', '<', cutoff)
          .where('state', 'in', ['sent', 'failed', 'skipped'])
          .where((eb) => eb.not(eb.exists(eb.selectFrom('notification_delivery').select('notification_delivery.id').whereRef('notification_delivery.message_id', '=', 'notification_message.id'))))
          .limit(batchSize)
          .executeTakeFirstOrThrow(),
      );
      return deliveries + messages;
    },
  };
}

/** Apaga o que passou do prazo nas tabelas da plataforma e em cada tenant. O erro de um tenant não para os outros. */
export async function purgeExpired(spaces: NotificationSpaces, tenantIds: readonly string[], opts: { readonly now?: Date; readonly batchSize?: number } = {}): Promise<number> {
  const metrics = { incrementDeleted: recordPurged };
  const run = async (store: PurgeStore, ofTenant: boolean): Promise<number> => {
    const rules = NOTIFICATION_RETENTION.filter((r) => TENANT_CATEGORIES.includes(r.category) === ofTenant);
    return (await applyNotificationRetention(async () => rules, store, metrics, opts)).reduce((n, r) => n + r.deletedCount, 0);
  };
  let total = await run(globalStore(spaces.global), false);
  for (const tenantId of tenantIds) {
    try {
      total += await run(tenantStore(spaces.tenant(tenantId)), true);
    } catch (err) {
      if (!['ER_NO_SUCH_TABLE', 'ER_BAD_DB_ERROR'].includes((err as { code?: string }).code ?? '')) log.warn({ err, tenant_id: tenantId }, 'retenção de avisos falhou no tenant');
    }
  }
  return total;
}

/** Retenção diária dos avisos (T065, CONST IV). */
export function retentionJob(spaces: () => NotificationSpaces): DomainJob {
  return { name: 'notification-retention', everyMs: DAY_MS, run: async (db) => purgeExpired(spaces(), await listTenantIds(db)) };
}

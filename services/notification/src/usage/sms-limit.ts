import { sql, type Kysely } from 'kysely';
import { createLogger } from '@koovela/platform-logger';
import type { NotificationTenantDb } from '../db.ts';
import type { DeliverDeps } from '../dispatch/deliver-types.ts';
import { queueMessage } from '../messages/messages.ts';
import { recordQuotaThreshold } from '../metrics.ts';
import { inQuietHours, type ReminderSettings } from '../reminders/schedule.ts';
import type { NotificationSpaces } from '../tenant-db.ts';

const log = createLogger({ service: 'notification', level: 'info' });

/** Limite diário mostrado na G22 enquanto ninguém grava outro. */
export const DEFAULT_DAILY_SMS = 500;
/** A G22 grava só o limite diário; a cota do mês é 30 vezes ele até a 019 trazer a cota do plano. */
export const MONTHLY_FACTOR = 30;
const WARN_AT = 0.8;
const QUOTA_CONSUMER = 'notification.sms_quota';
const HOUR_MS = 3_600_000;

export interface SmsLimits {
  readonly daily: number;
  readonly monthly: number;
}

/** Limites de SMS do tenant: a linha própria dele, se existir, ou a que vale para todos (REQ-NOT-062/063). */
export async function smsLimits(spaces: NotificationSpaces, tenantId: string): Promise<SmsLimits> {
  const rows = await spaces.global
    .selectFrom('notification_limit')
    .select(['scope', 'daily_limit', 'monthly_limit'])
    .where('channel', '=', 'sms')
    .where((eb) => eb.or([eb('scope', '=', 'global'), eb.and([eb('scope', '=', 'tenant'), eb('scope_id', '=', tenantId)])]))
    .execute();
  const row = rows.find((r) => r.scope === 'tenant') ?? rows[0];
  return row ? { daily: Number(row.daily_limit), monthly: Number(row.monthly_limit) } : { daily: DEFAULT_DAILY_SMS, monthly: DEFAULT_DAILY_SMS * MONTHLY_FACTOR };
}

/**
 * O tenant já gastou o SMS de hoje (dia em UTC, como `notification_usage_daily`)? A conta é lida antes de cada
 * envio: avisos que saem no mesmo instante podem passar do limite em poucas unidades, e o alerta sai do mesmo jeito.
 */
export async function smsLimitReached(spaces: NotificationSpaces, db: Kysely<NotificationTenantDb>, tenantId: string): Promise<boolean> {
  const [{ daily }, used] = await Promise.all([
    smsLimits(spaces, tenantId),
    db.selectFrom('notification_usage_daily').select('sent_count').where('channel', '=', 'sms').where('day', '=', sql<string>`UTC_DATE()`).executeTakeFirst(),
  ]);
  return Number(used?.sent_count ?? 0) >= daily;
}

/** Quando o SMS adiado volta a poder sair: a virada do dia em UTC ou, se ela cair no silêncio da filial, o fim dele. */
export function smsResumesAt(now: Date, settings: Pick<ReminderSettings, 'quietStartHour' | 'quietEndHour'>, timezone: string): Date {
  let at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  for (let i = 0; i < 24 && inQuietHours(at, settings, timezone); i += 1) at = new Date(at.getTime() + HOUR_MS);
  return at;
}

/**
 * Avisa os Proprietários, uma vez por mês, quando o tenant chega a 80% da cota de SMS (REQ-NOT-063). O SMS já
 * saiu: um erro aqui só vai para o log, e o próximo SMS tenta de novo.
 */
export async function warnSmsQuota(deps: DeliverDeps, db: Kysely<NotificationTenantDb>, tenantId: string): Promise<void> {
  try {
    const [{ monthly }, used] = await Promise.all([
      smsLimits(deps.spaces, tenantId),
      db
        .selectFrom('notification_usage_daily')
        .select([sql<string>`COALESCE(SUM(sent_count), 0)`.as('sent'), sql<string>`DATE_FORMAT(UTC_DATE(), '%Y-%m')`.as('month')])
        .where('channel', '=', 'sms')
        .where('day', '>=', sql<string>`DATE_FORMAT(UTC_DATE(), '%Y-%m-01')`)
        .executeTakeFirstOrThrow(),
    ]);
    const sent = Number(used.sent);
    if (monthly <= 0 || sent < monthly * WARN_AT) return;
    const claim = { consumer: QUOTA_CONSUMER, event_id: `sms-quota:${used.month}` };
    const warned = await db.selectFrom('notification_inbox').select('event_id').where('consumer', '=', claim.consumer).where('event_id', '=', claim.event_id).executeTakeFirst();
    if (warned) return;
    if (!deps.staff) throw new Error('contatos da equipe não configurados');
    const business = (await deps.ports.businesses(tenantId))[0];
    const branchId = business?.branches[0]?.branch_id;
    if (!business || !branchId) return;
    const owners = (await deps.staff.recipients({ tenantId, branchId, professionalId: null })).filter((r) => r.role === 'owner');
    if (owners.length === 0) return;
    const first = await db.transaction().execute(async (trx) => {
      const r = await trx.insertInto('notification_inbox').ignore().values(claim).executeTakeFirst();
      if (Number(r.numInsertedOrUpdatedRows ?? 0n) === 0) return false;
      for (const owner of owners) {
        await queueMessage(trx, {
          key: `${claim.event_id}:${owner.person_id}`,
          typeCode: 'sms_quota_warning',
          consumerId: owner.person_id,
          context: { branch_id: branchId, business_id: business.business_id, sms_sent: sent, sms_quota: monthly },
        });
      }
      return true;
    });
    if (first) recordQuotaThreshold('sms');
  } catch (err) {
    log.warn({ reason: (err as { code?: string }).code ?? (err as Error).name, tenant_id: tenantId }, 'aviso de 80% da cota de SMS não saiu');
  }
}

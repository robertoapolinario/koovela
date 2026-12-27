import type { Kysely, Transaction } from 'kysely';
import type { AppointmentEventType } from '@koovela/domain-appointment-state';
import { record, type AuditCategory, type AuditEntry, type AuditProfile } from '@koovela/platform-audit';
import { createEnvelope, enqueue, relayOnce, type Publisher } from '@koovela/platform-outbox';
import type { SchedulingGlobalDb, SchedulingTenantDb } from './db.ts';
import { DOMAIN, SCHEDULING_EXCHANGE } from './domain.ts';
import { sharedSpaces, type SchedulingSpaces } from './tenant-db.ts';
import { uuidV5 } from './uuid-v5.ts';

export type SchedulingEventType =
  | 'scheduling.hold.created.v1'
  | 'scheduling.hold.extended.v1'
  | 'scheduling.hold.expired.v1'
  | 'scheduling.hold.released.v1'
  | 'scheduling.hold.converted.v1'
  | 'scheduling.occupation.created.v1'
  | 'scheduling.occupation.released.v1'
  | 'scheduling.occupation.conflict_rejected.v1'
  | 'scheduling.cross_tenant_conflict.detected.v1'
  | 'scheduling.availability.invalidated.v1'
  | 'scheduling.service_never_fits.v1'
  | 'scheduling.double_booking.detected.v1'
  | 'scheduling.availability_summary.changed.v1'
  | 'scheduling.settings.updated.v1'
  | 'scheduling.slot_offer.sent.v1'
  | 'scheduling.slot_offer.accepted.v1'
  | 'scheduling.slot_offer.declined.v1'
  | 'scheduling.slot_offer.lost.v1'
  | 'scheduling.slot_offer.expired.v1'
  | 'scheduling.waitlist_entry.joined.v1'
  | 'scheduling.waitlist_entry.fulfilled.v1'
  | 'scheduling.waitlist_entry.cancelled.v1'
  | 'scheduling.waitlist_entry.expired.v1'
  | 'scheduling.waitlist_entry.closed_auto.v1'
  | 'scheduling.idle_rule.changed.v1'
  | 'scheduling.offers_opt_in.granted.v1'
  | 'scheduling.offers_opt_in.revoked.v1'
  | AppointmentEventType;

export interface SchedulingEventContext {
  readonly tenantId: string;
  readonly actorType: 'user' | 'system' | 'sre' | 'pipeline';
  readonly actorId: string;
  readonly correlationId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const actorUuid = (id: string): string => (UUID.test(id) ? id : uuidV5(`actor:${id}`));
export const requestUuid = (id: string): string => (UUID.test(id) ? id : uuidV5(`request:${id}`));

export async function enqueueSchedulingEvent(
  trx: Transaction<SchedulingTenantDb> | Kysely<SchedulingTenantDb>,
  eventType: SchedulingEventType,
  data: Record<string, unknown>,
  ctx: SchedulingEventContext,
): Promise<string> {
  const env = createEnvelope({
    event_type: eventType,
    tenant_id: ctx.tenantId,
    actor: { type: ctx.actorType, id: ctx.actorId },
    correlation_id: ctx.correlationId,
    data,
  });
  await enqueue(trx as never, DOMAIN, SCHEDULING_EXCHANGE, env);
  return env.event_id;
}

export async function recordSchedulingAudit(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Transaction<any> | Kysely<any>,
  input: {
    readonly category: AuditCategory;
    readonly action: string;
    readonly profile: AuditProfile;
    readonly actorId: string;
    readonly tenantId?: string | null | undefined;
    readonly supportSessionId?: string | null | undefined;
    readonly target: { readonly type: string; readonly id: string };
    readonly justification?: string | null | undefined;
    readonly ip?: string | null | undefined;
    readonly requestId: string;
    readonly correlationId: string;
    readonly details?: Record<string, unknown> | undefined;
  },
): Promise<string> {
  const entry: AuditEntry = {
    category: input.category,
    action: input.action,
    result: 'allowed',
    actor: { id: actorUuid(input.actorId), profile: input.profile },
    tenantId: input.tenantId ?? null,
    supportSessionId: input.supportSessionId ?? null,
    target: input.target,
    justification: input.justification ?? null,
    ip: input.ip ?? null,
    requestId: requestUuid(input.requestId),
    correlationId: input.correlationId,
    details: input.details,
  };
  return record(trx as never, DOMAIN, entry);
}

/** Relay do outbox do `scheduling` em cada schema de tenant (`t_<hex32>`). */
export function schedulingTenantOutboxRelay(
  opts: {
    readonly listActiveTenantIds?: (db: Kysely<SchedulingGlobalDb>) => Promise<string[]>;
    readonly spaces?: () => SchedulingSpaces;
    readonly batchTenants?: number;
  } = {},
) {
  let offset = 0;
  return async (db: Kysely<SchedulingGlobalDb>, publisher: Publisher): Promise<number> => {
    const limit = opts.batchTenants ?? 50;
    const tenantIds = opts.listActiveTenantIds ? await opts.listActiveTenantIds(db) : await listTenantIdsFromSchemata(limit, offset, db);
    if (!opts.listActiveTenantIds) {
      offset = tenantIds.length < limit ? 0 : offset + limit;
    }
    let total = 0;
    const spaces = (opts.spaces ?? sharedSpaces)();
    for (const id of tenantIds) {
      const n = await relayOnce(spaces.tenant(id), DOMAIN, publisher).catch((e: { code?: string }) => {
        if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return 0;
        throw e;
      });
      total += n;
    }
    return total;
  };
}

/** Todos os tenants, em páginas de `pageSize`, para jobs que não podem parar nos primeiros (spec 013, T039). */
export async function listAllTenantIdsFromSchemata(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  source: SchedulingSpaces | Kysely<any> = sharedSpaces(),
  pageSize = 200,
): Promise<string[]> {
  const all: string[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await listTenantIdsFromSchemata(pageSize, offset, source);
    all.push(...page);
    if (page.length < pageSize) return all;
  }
}

export async function listTenantIdsFromSchemata(
  limit = 100,
  offset = 0,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  source: SchedulingSpaces | Kysely<any> = sharedSpaces(),
): Promise<string[]> {
  const { sql } = await import('kysely');
  const exec = 'platform' in source ? source.platform : source;
  const rows = await sql<{ s: string }>`
    SELECT SCHEMA_NAME AS s
    FROM information_schema.SCHEMATA
    WHERE SCHEMA_NAME LIKE 't\\_%' AND CHAR_LENGTH(SCHEMA_NAME) = 34
    ORDER BY SCHEMA_NAME
    LIMIT ${limit} OFFSET ${offset}
  `.execute(exec);
  return rows.rows.map((r) => {
    const hex = r.s.slice(2);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  });
}

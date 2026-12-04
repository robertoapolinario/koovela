import type { Kysely, Transaction } from 'kysely';
import { record, type AuditCategory, type AuditEntry, type AuditProfile } from '@koovela/platform-audit';
import { createEnvelope, enqueue, relayOnce, type Publisher } from '@koovela/platform-outbox';
import type { CatalogGlobalDb, CatalogTenantDb } from './db.ts';
import { CATALOG_EXCHANGE, DOMAIN } from './domain.ts';
import { sharedSpaces, type CatalogSpaces } from './tenant-db.ts';
import { uuidV5 } from './uuid-v5.ts';

export type CatalogEventType =
  | 'catalog.service.published.v1'
  | 'catalog.service.changed.v1'
  | 'catalog.service.deactivated.v1'
  | 'catalog.service.version_published.v1'
  | 'catalog.branch_availability.changed.v1'
  | 'catalog.combo.changed.v1'
  | 'catalog.combo.deactivated.v1'
  | 'catalog.package.changed.v1'
  | 'catalog.package.deactivated.v1';

export interface EventContext {
  readonly tenantId: string;
  readonly actorType: 'user' | 'system' | 'sre' | 'pipeline';
  readonly actorId: string;
  readonly correlationId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const actorUuid = (id: string): string => (UUID.test(id) ? id : uuidV5(`actor:${id}`));
export const requestUuid = (id: string): string => (UUID.test(id) ? id : uuidV5(`request:${id}`));

export async function publishCatalogEvent(
  trx: Transaction<CatalogTenantDb> | Kysely<CatalogTenantDb>,
  eventType: CatalogEventType,
  data: Record<string, unknown>,
  ctx: EventContext,
): Promise<string> {
  const env = createEnvelope({
    event_type: eventType,
    tenant_id: ctx.tenantId,
    actor: { type: ctx.actorType, id: ctx.actorId },
    correlation_id: ctx.correlationId,
    data,
  });
  await enqueue(trx as never, DOMAIN, CATALOG_EXCHANGE, env);
  return env.event_id;
}

export interface CatalogAuditInput {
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
}

export async function recordCatalogAudit(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Transaction<any> | Kysely<any>,
  input: CatalogAuditInput,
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

/**
 * Relay do outbox do `catalog` em cada schema de tenant (`t_<hex32>`), mantendo a mesma
 * semântica em lotes do `tenantOutboxRelay` sem importar `services/tenancy`.
 */
export function catalogTenantOutboxRelay(
  opts: {
    readonly listActiveTenantIds?: (db: Kysely<CatalogGlobalDb>) => Promise<string[]>;
    readonly spaces?: () => CatalogSpaces;
    readonly batchTenants?: number;
  } = {},
) {
  let offset = 0;
  return async (db: Kysely<CatalogGlobalDb>, publisher: Publisher): Promise<number> => {
    const limit = opts.batchTenants ?? 50;
    const tenantIds = opts.listActiveTenantIds ? await opts.listActiveTenantIds(db) : await listTenantsSafe(limit, offset);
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

/**
 * Descobre schemas `t_<hex32>` via `information_schema.SCHEMATA` (metadata de catálogo do MySQL)
 * para manter isolamento completo sem ler `tenancy_tenant` (G-VII).
 */
export async function listTenantIdsFromSchemata(limit = 100, offset = 0, spaces: CatalogSpaces = sharedSpaces()): Promise<string[]> {
  const { sql } = await import('kysely');
  const rows = await sql<{ s: string }>`
    SELECT SCHEMA_NAME AS s
    FROM information_schema.SCHEMATA
    WHERE SCHEMA_NAME LIKE 't\\_%' AND CHAR_LENGTH(SCHEMA_NAME) = 34
    ORDER BY SCHEMA_NAME
    LIMIT ${limit} OFFSET ${offset}
  `.execute(spaces.platform);
  return rows.rows.map((r) => {
    const hex = r.s.slice(2);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  });
}

async function listTenantsSafe(limit: number, offset: number): Promise<string[]> {
  return listTenantIdsFromSchemata(limit, offset);
}

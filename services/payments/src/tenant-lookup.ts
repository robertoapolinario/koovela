import { parseSchemaName } from '@koovela/platform-tenancy';
import { sql, type Kysely } from 'kysely';
import type { CatalogPackagePort } from './clients/catalog.ts';
import type { SchedulingPort } from './clients/scheduling.ts';

/**
 * Lists tenant UUIDs discovered from tenant schemas (`t_<uuid_hex>`) in `INFORMATION_SCHEMA`.
 * Used strictly for server-side lookup when a consumer calls a route without `{slug}` in the path
 * (where the gateway intentionally strips `X-Tenant-Id` and the consumer credential carries no `tid`).
 */
export async function listTenantIdsFromSchemas(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  schemaLookupDb: Kysely<any>,
): Promise<readonly string[]> {
  let rows: Array<{ schema_name?: unknown; SCHEMA_NAME?: unknown }>;
  try {
    const res = await sql<{ schema_name: string }>`
      SELECT SCHEMA_NAME AS schema_name
      FROM INFORMATION_SCHEMA.SCHEMATA
      WHERE SCHEMA_NAME LIKE 't\\_%'
    `.execute(schemaLookupDb);
    rows = res.rows;
  } catch {
    return [];
  }

  const tenantIds: string[] = [];
  for (const row of rows) {
    const rawName = row.schema_name ?? row.SCHEMA_NAME;
    if (typeof rawName !== 'string') continue;
    const tenantId = parseSchemaName(rawName);
    if (tenantId) tenantIds.push(tenantId);
  }
  return tenantIds;
}

/**
 * Resolves the owning tenant for a `payments_payment_request` belonging to `consumerId`
 * (or unbound when `consumer_id` is NULL). Returns `undefined` when not found or owned by
 * another consumer, so routes always fail closed with 404 without leaking cross-tenant existence.
 */
export async function resolveTenantByPaymentRequestId(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  schemaLookupDb: Kysely<any>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tenantDbFor: (tenantId: string) => Kysely<any>,
  consumerId: string,
  requestId: string,
): Promise<string | undefined> {
  const tenantIds = await listTenantIdsFromSchemas(schemaLookupDb);
  for (const tenantId of tenantIds) {
    try {
      const row = await tenantDbFor(tenantId)
        .selectFrom('payments_payment_request')
        .select(['id', 'consumer_id'])
        .where('id', '=', requestId)
        .limit(1)
        .executeTakeFirst();
      if (!row) continue;
      if (row.consumer_id && String(row.consumer_id) !== consumerId) {
        return undefined;
      }
      return tenantId;
    } catch {
      // Schema may not have payments tables yet; continue scanning remaining schemas.
    }
  }
  return undefined;
}

/**
 * Resolves the owning tenant for an `appointmentId` owned by `consumerId` using the existing
 * internal `scheduling` payment-context contract (zero cross-domain DB reads).
 * Returns `undefined` when not found or owned by another consumer.
 */
export async function resolveTenantByAppointmentId(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  schemaLookupDb: Kysely<any>,
  scheduling: SchedulingPort,
  consumerId: string,
  appointmentId: string,
): Promise<string | undefined> {
  const tenantIds = await listTenantIdsFromSchemas(schemaLookupDb);
  for (const tenantId of tenantIds) {
    const ctx = await scheduling.getPaymentContext(tenantId, appointmentId);
    if (!ctx) continue;
    if (ctx.consumer_id !== consumerId) return undefined;
    return tenantId;
  }
  return undefined;
}

/**
 * Resolves the owning tenant for a `packageId` using the existing internal `catalog`
 * package-version contract (zero cross-domain DB reads).
 * Returns `undefined` when not found.
 */
export async function resolveTenantByPackageId(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  schemaLookupDb: Kysely<any>,
  catalog: CatalogPackagePort,
  packageId: string,
): Promise<string | undefined> {
  const tenantIds = await listTenantIdsFromSchemas(schemaLookupDb);
  for (const tenantId of tenantIds) {
    const pkg = await catalog.getPackageForPurchase(tenantId, packageId);
    if (pkg) return tenantId;
  }
  return undefined;
}

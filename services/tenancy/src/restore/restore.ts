import { sql, type Kysely } from 'kysely';
import { applyPending, type DbAccess, type LoadedMigration } from '@koovela/migrations';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, schemaNameFor, uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import { versionsIn } from '../migration-runs/tenant-result.ts';
import type { RestoreEngine } from './engine.ts';

/**
 * Restauração de um tenant num espaço separado (spec 002, T076; research R10; REQ-TEN-055;
 * data-model.md `tenant_restore`). O espaço em uso (`t_x`) e os outros tenants não são tocados:
 *   1. `requestRestore` registra o pedido (`restoring`) com o espaço `r_<hex32>_<ts>`;
 *   2. `runRestore` restaura pelo motor (snapshot + binlog até o instante) em `r_…` e aplica as
 *      migrações que faltam desde a versão do snapshot até a versão atual do código, para a troca
 *      não levar o tenant a uma versão velha; então `ready_for_review`. Falha → `failed`.
 * A troca só acontece com aprovação registrada (swap.ts).
 */
export type RestoreStatus = 'restoring' | 'ready_for_review' | 'approved' | 'swapped' | 'discarded' | 'failed';

export const RESTORE_SCHEMA = /^[ro]_[0-9a-f]{32}_[0-9]+$/;
export const restoreSchemaFor = (tenantId: string, at: Date) => `r_${schemaNameFor(tenantId).slice(2)}_${Math.floor(at.getTime() / 1000)}`;
export const oldSchemaFor = (tenantId: string, at: Date) => `o_${schemaNameFor(tenantId).slice(2)}_${Math.floor(at.getTime() / 1000)}`;

export interface RestoreView {
  readonly restore_id: string;
  readonly tenant_id: string;
  readonly restore_point: string;
  readonly temp_schema: string;
  readonly status: RestoreStatus;
  readonly approved_by: string | null;
  readonly cleanup_due_at: string | null;
}

export async function restoreView(db: Kysely<TenancyDb>, restoreId: string): Promise<RestoreView> {
  const r = await db.selectFrom('tenancy_tenant_restore').selectAll().where('restore_id', '=', uuidToBin(restoreId)).executeTakeFirst();
  if (!r) throw new AppError('tenancy.restore_not_found', 404, { vars: { restore_id: restoreId } });
  return {
    restore_id: binToUuid(r.restore_id),
    tenant_id: binToUuid(r.tenant_id),
    restore_point: r.restore_point.toISOString(),
    temp_schema: r.temp_schema,
    status: r.status,
    approved_by: r.approved_by,
    cleanup_due_at: r.cleanup_due_at ? r.cleanup_due_at.toISOString() : null,
  };
}

export async function requestRestore(db: Kysely<TenancyDb>, input: { readonly tenantId: string; readonly point: Date; readonly now?: Date }): Promise<RestoreView> {
  const now = input.now ?? new Date();
  if (Number.isNaN(input.point.getTime()) || input.point.getTime() > now.getTime()) throw new AppError('tenancy.restore_point_invalid', 422);
  const tenant = await db.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', uuidToBin(input.tenantId)).executeTakeFirst();
  if (!tenant) throw new AppError('tenancy.tenant_not_found', 404, { vars: { tenant_id: input.tenantId } });
  const id = newId();
  await db
    .insertInto('tenancy_tenant_restore')
    .values({ restore_id: uuidToBin(id), tenant_id: uuidToBin(input.tenantId), restore_point: input.point, temp_schema: restoreSchemaFor(input.tenantId, now), status: 'restoring', approved_by: null, cleanup_due_at: null })
    .execute();
  return restoreView(db, id);
}

export interface RunRestoreDeps {
  readonly db: Kysely<TenancyDb>;
  readonly engine: RestoreEngine;
  readonly migrator: DbAccess;
  /** Migrações de schema de tenant do código em uso. */
  readonly migrations: readonly LoadedMigration[];
}

export async function runRestore(deps: RunRestoreDeps, restoreId: string): Promise<RestoreView> {
  const r = await restoreView(deps.db, restoreId);
  if (r.status !== 'restoring') return r;
  const setStatus = (status: RestoreStatus) => deps.db.updateTable('tenancy_tenant_restore').set({ status }).where('restore_id', '=', uuidToBin(restoreId)).execute();
  try {
    const snap = await deps.engine.restore({ schema: schemaNameFor(r.tenant_id), point: new Date(r.restore_point), target: r.temp_schema });
    // O `_migrations` copiado é a verdade do espaço restaurado; a tag do snapshot (T088) só confere.
    const restored = await versionsIn(deps.migrator, r.temp_schema);
    for (const [domain, v] of Object.entries(snap.versions)) {
      if ((restored[domain]?.version ?? 0) !== v) throw Object.assign(new Error(`${domain}: snapshot diz v${v}, o espaço restaurado tem v${restored[domain]?.version ?? 0}`), { code: 'restore_version_mismatch' });
    }
    await applyPending(deps.migrator, r.temp_schema, deps.migrations);
    await setStatus('ready_for_review');
  } catch (e) {
    await setStatus('failed');
    await deps.db.updateTable('tenancy_tenant_restore').set({ cleanup_due_at: sql<Date>`DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 7 DAY)` }).where('restore_id', '=', uuidToBin(restoreId)).execute();
    throw e;
  }
  return restoreView(deps.db, restoreId);
}

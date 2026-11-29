import { sql, type Kysely } from 'kysely';
import { applyTableGrants, db as migratorDb, type DbAccess, type LoadedMigration } from '@koovela/migrations';
import { AppError } from '@koovela/platform-errors';
import { schemaNameFor, uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import type { Actor } from '../lifecycle/state-machine.ts';
import { reactivate, suspend } from '../lifecycle/suspension.ts';
import { versionsIn } from '../migration-runs/tenant-result.ts';
import { recordAction } from '../ops-log.ts';
import { oldSchemaFor, restoreView, type RestoreView } from './restore.ts';

/**
 * Aprovação e troca do espaço restaurado (spec 002, T077; research R10; REQ-TEN-055).
 *   - sem `approved_by` (id técnico do aprovador) → recusa (`tenancy.restore_approval_required`);
 *   - registra `restore_approve` em `ops_action_log` e marca `approved` (mesma transação);
 *   - suspende o tenant (motivo `restore`), troca as tabelas num único `RENAME TABLE` atômico
 *     (`t_x.a → o_<hex32>_<ts>.a`, `r_….a → t_x.a`), reaplica os grants, atualiza
 *     `tenant_domain_version` pelo `_migrations` trocado, reativa (fecha só o motivo `restore`) e
 *     marca `swapped`, com limpeza das cópias em 7 dias (cleanup.ts).
 * Nada é apagado: o conteúdo anterior fica em `o_…` até a limpeza.
 */
export interface SwapDeps {
  readonly db: Kysely<TenancyDb>;
  readonly migrator: DbAccess;
  readonly migrations: readonly LoadedMigration[];
}

export interface ApproveInput {
  readonly restoreId: string;
  /** Id técnico de quem aprova (nunca e-mail). */
  readonly approvedBy: string;
  readonly justification: string;
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
  readonly now?: Date;
}

const CLEANUP_DAYS = 7;

async function tablesOf(admin: Kysely<unknown>, schema: string): Promise<string[]> {
  const r = await sql<{ t: string }>`SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${schema} AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`.execute(admin);
  return r.rows.map((x) => x.t);
}

export async function approveRestore(deps: SwapDeps, input: ApproveInput): Promise<RestoreView> {
  if (!input.approvedBy || input.approvedBy.includes('@')) throw new AppError('tenancy.restore_approval_required', 422);
  const r = await restoreView(deps.db, input.restoreId);
  if (r.status !== 'ready_for_review') throw new AppError('tenancy.restore_not_ready', 409, { vars: { status: r.status } });
  const now = input.now ?? new Date();
  const actor: Actor = { type: 'sre', id: input.approvedBy };

  await deps.db.transaction().execute(async (trx) => {
    await recordAction(trx, {
      actorId: input.approvedBy,
      action: 'restore_approve',
      targetTenantId: r.tenant_id,
      justification: input.justification,
      ip: input.ip,
      requestId: input.requestId,
      correlationId: input.correlationId,
      idempotencyKey: `restore:${input.restoreId}`,
    });
    const upd = await trx
      .updateTable('tenancy_tenant_restore')
      .set({ status: 'approved', approved_by: input.approvedBy })
      .where('restore_id', '=', uuidToBin(input.restoreId))
      .where('status', '=', 'ready_for_review')
      .executeTakeFirst();
    if (Number(upd.numUpdatedRows) !== 1) throw new AppError('tenancy.restore_not_ready', 409, { vars: { status: 'approved' } });
  });

  const live = schemaNameFor(r.tenant_id);
  const old = oldSchemaFor(r.tenant_id, now);
  const s = { tenantId: r.tenant_id, reason: 'restore' as const, source: 'tenancy', actor, note: `troca pelo espaço restaurado ${r.temp_schema}`, correlationId: input.correlationId };
  await suspend(deps.db, s);
  const admin = migratorDb(deps.migrator);
  try {
    await sql`CREATE DATABASE IF NOT EXISTS ${sql.id(old)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`.execute(admin);
    const current = await tablesOf(admin, live);
    const restored = await tablesOf(admin, r.temp_schema);
    const moves = [...current.map((t) => sql`${sql.id(live, t)} TO ${sql.id(old, t)}`), ...restored.map((t) => sql`${sql.id(r.temp_schema, t)} TO ${sql.id(live, t)}`)];
    await admin.connection().execute(async (c) => {
      // Um único RENAME: atômico. As FKs entre tabelas do mesmo schema seguem as tabelas movidas.
      await sql`SET SESSION FOREIGN_KEY_CHECKS = 0`.execute(c);
      try {
        await sql`RENAME TABLE ${sql.join(moves)}`.execute(c);
      } finally {
        await sql`SET SESSION FOREIGN_KEY_CHECKS = 1`.execute(c);
      }
    });
    const domains = [...new Set(deps.migrations.map((m) => m.domain))];
    await applyTableGrants(admin, live, { domains, appendOnly: new Set(deps.migrations.flatMap((m) => m.appendOnly)) });
    const versions = await versionsIn(deps.migrator, live);
    await deps.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('tenancy_tenant_domain_version').where('tenant_id', '=', uuidToBin(r.tenant_id)).execute();
      for (const [domain, v] of Object.entries(versions)) {
        await trx.insertInto('tenancy_tenant_domain_version').values({ tenant_id: uuidToBin(r.tenant_id), domain, version: v.version, phase: v.phase, applied_at: now }).execute();
      }
      await trx
        .updateTable('tenancy_tenant_restore')
        .set({ status: 'swapped', cleanup_due_at: new Date(now.getTime() + CLEANUP_DAYS * 86_400_000) })
        .where('restore_id', '=', uuidToBin(input.restoreId))
        .execute();
    });
  } catch (e) {
    // Troca não concluída: o tenant fica suspenso (motivo `restore`) para o SRE decidir; o alerta é o de suspensão.
    await deps.db.updateTable('tenancy_tenant_restore').set({ status: 'failed' }).where('restore_id', '=', uuidToBin(input.restoreId)).execute();
    throw e;
  } finally {
    await admin.destroy();
  }
  await reactivate(deps.db, s);
  return restoreView(deps.db, input.restoreId);
}

/** Descarta o espaço restaurado sem trocar; a cópia sai na limpeza, em 7 dias. */
export async function discardRestore(db: Kysely<TenancyDb>, restoreId: string, now = new Date()): Promise<RestoreView> {
  const r = await restoreView(db, restoreId);
  if (r.status === 'swapped' || r.status === 'discarded') throw new AppError('tenancy.restore_not_ready', 409, { vars: { status: r.status } });
  await db
    .updateTable('tenancy_tenant_restore')
    .set({ status: 'discarded', cleanup_due_at: new Date(now.getTime() + CLEANUP_DAYS * 86_400_000) })
    .where('restore_id', '=', uuidToBin(restoreId))
    .execute();
  return restoreView(db, restoreId);
}

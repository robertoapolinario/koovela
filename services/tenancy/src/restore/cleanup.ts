import { sql, type Kysely } from 'kysely';
import { db as migratorDb, type DbAccess } from '@koovela/migrations';
import { binToUuid, schemaNameFor } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import { RESTORE_SCHEMA } from './restore.ts';

/**
 * Limpeza das cópias da restauração (spec 002, T078; data-model.md `tenant_restore.cleanup_due_at`;
 * REQ-TEN-013). Remove, vencido o prazo de 7 dias, só os espaços `r_<hex32>_<ts>` e
 * `o_<hex32>_<ts>` do tenant da restauração. O nome é conferido contra o padrão antes de qualquer
 * `DROP`: um espaço `t_*` nunca entra aqui. Idempotente (`IF EXISTS`); roda diariamente no `workers`.
 */
export async function cleanupRestores(db: Kysely<TenancyDb>, migrator: DbAccess, now = new Date()): Promise<string[]> {
  const due = await db
    .selectFrom('tenancy_tenant_restore')
    .select(['restore_id', 'tenant_id', 'temp_schema'])
    .where('status', 'in', ['swapped', 'discarded', 'failed'])
    .where('cleanup_due_at', '<=', now)
    .execute();
  if (due.length === 0) return [];
  const admin = migratorDb(migrator);
  const dropped: string[] = [];
  try {
    for (const r of due) {
      const hex = schemaNameFor(binToUuid(r.tenant_id)).slice(2);
      const olds = await sql<{ s: string }>`SELECT SCHEMA_NAME AS s FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE ${`o\\_${hex}\\_%`}`.execute(admin);
      for (const schema of [r.temp_schema, ...olds.rows.map((x) => x.s)]) {
        if (!RESTORE_SCHEMA.test(schema) || !schema.includes(hex)) continue; // só cópias deste tenant
        await sql`DROP DATABASE IF EXISTS ${sql.id(schema)}`.execute(admin);
        dropped.push(schema);
      }
      await db.updateTable('tenancy_tenant_restore').set({ cleanup_due_at: null }).where('restore_id', '=', r.restore_id).execute();
    }
  } finally {
    await admin.destroy();
  }
  return dropped;
}

import { checkDdl, type GuardCode } from './ddl-guard.ts';
import type { LoadedMigration } from './migration.ts';
import { captureSql, referencedTables } from './sql.ts';

/**
 * Verificações de uma migração antes de aplicar (spec 002, T017 e T018):
 * - toda tabela citada é do próprio domínio (prefixo `<domínio>_`, research R2; REQ-TEN-003);
 * - nenhum nome de schema escrito no SQL: o executor aplica no schema alvo (REQ-TEN-040);
 * - DDL online e cópia de dados só na fase `migrate` (`ddl-guard.ts`; REQ-TEN-032).
 */
export type ViolationCode = 'foreign_table' | 'qualified_name' | GuardCode;

export interface Violation {
  readonly code: ViolationCode;
  readonly direction: 'up' | 'down';
  readonly statement: string;
  readonly table?: string;
}

/** Tabela do próprio executor, presente em todo schema (data-model §2). */
const EXECUTOR_TABLES = new Set(['_migrations']);

export async function checkMigration(m: LoadedMigration): Promise<Violation[]> {
  const out: Violation[] = [];
  for (const direction of ['up', 'down'] as const) {
    const statements = await captureSql(m[direction]);
    for (const statement of statements) {
      for (const ref of referencedTables(statement)) {
        if (ref.schema) out.push({ code: 'qualified_name', direction, statement, table: `${ref.schema}.${ref.table}` });
        else if (!ref.table.startsWith(`${m.domain}_`) && !EXECUTOR_TABLES.has(ref.table)) {
          out.push({ code: 'foreign_table', direction, statement, table: ref.table });
        }
      }
    }
    for (const v of checkDdl(m.phase, statements, direction)) out.push({ ...v, direction });
  }
  return out;
}

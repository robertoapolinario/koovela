import { DummyDriver, Kysely, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler, type CompiledQuery } from 'kysely';
import type { MigrationDb } from './migration.ts';

/**
 * Verificação estática do SQL de uma migração (research R2): a migração roda contra um Kysely sem
 * banco, que só guarda o SQL compilado. Assim o executor confere tabelas e DDL antes de aplicar.
 */
export async function captureSql(fn: (db: MigrationDb) => Promise<void>): Promise<string[]> {
  const captured: string[] = [];
  const db = new Kysely<unknown>({
    dialect: {
      createAdapter: () => new MysqlAdapter(),
      createDriver: () => {
        const d = new DummyDriver();
        d.acquireConnection = async () => ({
          executeQuery: async (q: CompiledQuery) => {
            captured.push(q.sql);
            return { rows: [] };
          },
          // eslint-disable-next-line require-yield
          streamQuery: async function* () {
            return;
          },
        });
        return d;
      },
      createIntrospector: (k) => new MysqlIntrospector(k),
      createQueryCompiler: () => new MysqlQueryCompiler(),
    },
  });
  try {
    await fn(db as MigrationDb);
  } finally {
    await db.destroy();
  }
  return captured;
}

/** Remove literais de texto e comentários, para que palavras dentro deles não contem como SQL. */
export function stripLiterals(sql: string): string {
  return sql
    .replace(/'(?:[^'\\]|\\.|'')*'/g, "''")
    .replace(/"(?:[^"\\]|\\.|"")*"/g, '""')
    .replace(/--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
}

export interface TableRef {
  readonly table: string;
  readonly schema?: string;
}

const ID = '(?:`([^`]+)`|([A-Za-z_][\\w$]*))';
const QID = `${ID}(?:\\s*\\.\\s*${ID})?`;
const TABLE_AFTER = [
  `\\bcreate\\s+(?:temporary\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?${QID}`,
  `\\balter\\s+table\\s+${QID}`,
  `\\bdrop\\s+table\\s+(?:if\\s+exists\\s+)?${QID}`,
  `\\btruncate\\s+(?:table\\s+)?${QID}`,
  `\\b(?:insert|replace)\\s+(?:ignore\\s+)?into\\s+${QID}`,
  `^\\s*update\\s+(?:ignore\\s+)?${QID}`,
  `\\bdelete\\s+from\\s+${QID}`,
  `\\bfrom\\s+${QID}`,
  `\\bjoin\\s+${QID}`,
  `\\breferences\\s+${QID}`,
  `\\bindex\\s+${ID}\\s+on\\s+${QID}`,
  `\\brename\\s+table\\s+${QID}\\s+to\\s+${QID}`,
];
const IGNORED = new Set(['dual']);

function refsFrom(m: RegExpExecArray, offset: number): TableRef[] {
  // Cada QID ocupa 4 grupos: [esq. com crase, esq. nu, dir. com crase, dir. nu].
  const out: TableRef[] = [];
  for (let i = offset; i + 3 < m.length; i += 4) {
    const left = m[i] ?? m[i + 1];
    const right = m[i + 2] ?? m[i + 3];
    if (!left) continue;
    out.push(right ? { schema: left, table: right } : { table: left });
  }
  return out;
}

/** Tabelas citadas num comando SQL (com o schema, quando o comando o escreve). */
export function referencedTables(statement: string): TableRef[] {
  const sql = stripLiterals(statement);
  const out: TableRef[] = [];
  for (const src of TABLE_AFTER) {
    const re = new RegExp(src, 'gi');
    // `index <nome> on <tabela>`: os 2 primeiros grupos são o nome do índice.
    const offset = src.includes('\\bindex\\s+') ? 3 : 1;
    for (let m = re.exec(sql); m; m = re.exec(sql)) out.push(...refsFrom(m, offset));
  }
  const seen = new Set<string>();
  return out.filter((r) => {
    const key = `${r.schema ?? ''}.${r.table}`.toLowerCase();
    if (IGNORED.has(r.table.toLowerCase()) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

import {
  ColumnNode,
  InsertQueryNode,
  PrimitiveValueListNode,
  TableNode,
  UpdateQueryNode,
  ValueListNode,
  ValueNode,
  ValuesNode,
  type KyselyPlugin,
  type OperationNode,
  type PluginTransformQueryArgs,
  type PluginTransformResultArgs,
  type QueryResult,
  type RootOperationNode,
  type UnknownRow,
} from 'kysely';
import { isEnvelope } from './envelope.ts';

/**
 * Guarda de dado pessoal em repouso (spec 003, T008; CONST IV). Plugin do Kysely que recusa, antes
 * de ir ao banco, todo `INSERT`/`UPDATE` que grava numa coluna 🔒 um valor que não é envelope
 * cifrado (`kv<n>.…`). Assim um campo pessoal não chega em claro ao banco nem por engano. Escrita
 * por SQL cru (`sql\`…\``) não passa pelo plugin: o domínio escreve essas colunas só pelo query builder.
 */
export type PiiColumns = Readonly<Record<string, readonly string[]>>;

export class PlaintextPiiError extends Error {
  readonly code = 'pii_plaintext';
  constructor(table: string, column: string) {
    super(`dado pessoal em claro em ${table}.${column}: cifre antes de gravar`);
  }
}

const tableName = (n: OperationNode | undefined): string | undefined => (n && TableNode.is(n) ? n.table.identifier.name : undefined);
const columnName = (n: OperationNode): string | undefined => (ColumnNode.is(n) ? n.column.name : undefined);

function check(table: string, column: string, value: unknown): void {
  if (value === null || value === undefined) return;
  if (!isEnvelope(value)) throw new PlaintextPiiError(table, column);
}

export function piiGuardPlugin(columns: PiiColumns): KyselyPlugin {
  return {
    transformQuery({ node }: PluginTransformQueryArgs): RootOperationNode {
      if (InsertQueryNode.is(node)) {
        const table = tableName(node.into);
        const pii = table ? columns[table] : undefined;
        if (table && pii && node.columns && node.values && ValuesNode.is(node.values)) {
          const names = node.columns.map((c) => c.column.name);
          for (const row of node.values.values) {
            const values: unknown[] = PrimitiveValueListNode.is(row) ? [...row.values] : ValueListNode.is(row) ? row.values.map((v) => (ValueNode.is(v) ? v.value : v)) : [];
            names.forEach((n, i) => {
              if (pii.includes(n)) check(table, n, values[i]);
            });
          }
        }
      } else if (UpdateQueryNode.is(node)) {
        const table = tableName(node.table);
        const pii = table ? columns[table] : undefined;
        for (const u of (pii && node.updates) || []) {
          const n = columnName(u.column);
          if (n && pii?.includes(n)) check(table as string, n, ValueNode.is(u.value) ? u.value.value : u.value);
        }
      }
      return node;
    },
    async transformResult({ result }: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
      return result;
    },
  };
}

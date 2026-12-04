import type { CatalogSpaces } from '../tenant-db.ts';

function eqVal(a: unknown, b: unknown): boolean {
  if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) return a.equals(b);
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return a === b;
}

function matchFilter(row: Record<string, unknown>, col: string, op: string, val: unknown): boolean {
  const cur = row[col];
  if (op === '=') return eqVal(cur, val);
  if (op === '!=') return !eqVal(cur, val);
  if (op === 'is') return val === null ? cur == null : cur === val;
  if (op === '<=') return Number(cur instanceof Date ? cur.getTime() : cur) <= Number(val instanceof Date ? val.getTime() : val);
  if (op === 'in' && Array.isArray(val)) return val.some((v) => eqVal(cur, v));
  return true;
}

export type MockTables = Record<string, Record<string, unknown>[]>;

/**
 * Banco em memória leve compatível com os métodos Kysely usados nos handlers do `catalog`
 * para testes de contrato HTTP sem Docker/MySQL.
 */
export function makeMockSpaces(seed: MockTables): CatalogSpaces {
  const tables: MockTables = Object.fromEntries(
    Object.entries(seed).map(([k, v]) => [k, v.map((r) => ({ ...r }))]),
  );
  const rowsOf = (table: string) => (tables[table] ??= []);

  function buildDb() {
    const ops = {
      selectFrom(table: string) {
        const filters: [string, string, unknown][] = [];
        const chain = {
          selectAll: () => chain,
          select: () => chain,
          distinct: () => chain,
          limit: () => chain,
          orderBy: () => chain,
          where(col: unknown, op?: string, val?: unknown) {
            if (typeof col === 'string' && op !== undefined) filters.push([col, op, val]);
            return chain;
          },
          execute: async () =>
            rowsOf(table)
              .filter((r) => filters.every(([c, o, v]) => matchFilter(r, c, o, v)))
              .map((r) => ({ ...r })),
          executeTakeFirst: async () => (await chain.execute())[0],
          executeTakeFirstOrThrow: async () => {
            const first = (await chain.execute())[0];
            if (!first) throw new Error(`No row in ${table}`);
            return first;
          },
        };
        return chain;
      },
      insertInto(table: string) {
        let payload: Record<string, unknown>[] = [];
        const chain = {
          ignore: () => chain,
          values(v: Record<string, unknown> | Record<string, unknown>[]) {
            payload = Array.isArray(v) ? v : [v];
            return chain;
          },
          onDuplicateKeyUpdate: () => chain,
          execute: async () => {
            for (const row of payload) rowsOf(table).push({ created_at: new Date(), updated_at: new Date(), ...row });
            return [];
          },
          executeTakeFirst: async () => {
            await chain.execute();
            return { numInsertedOrUpdatedRows: BigInt(payload.length) };
          },
        };
        return chain;
      },
      updateTable(table: string) {
        let patch: Record<string, unknown> = {};
        const filters: [string, string, unknown][] = [];
        const chain = {
          set(s: Record<string, unknown>) {
            patch = s;
            return chain;
          },
          where(col: unknown, op?: string, val?: unknown) {
            if (typeof col === 'string' && op !== undefined) filters.push([col, op, val]);
            return chain;
          },
          execute: async () => {
            for (const r of rowsOf(table)) {
              if (filters.every(([c, o, v]) => matchFilter(r, c, o, v))) Object.assign(r, patch);
            }
            return [];
          },
          executeTakeFirst: async () => {
            await chain.execute();
            return { numUpdatedRows: 1n };
          },
        };
        return chain;
      },
      deleteFrom(table: string) {
        const filters: [string, string, unknown][] = [];
        const chain = {
          where(col: unknown, op?: string, val?: unknown) {
            if (typeof col === 'string' && op !== undefined) filters.push([col, op, val]);
            return chain;
          },
          execute: async () => {
            tables[table] = rowsOf(table).filter((r) => !filters.every(([c, o, v]) => matchFilter(r, c, o, v)));
            return [];
          },
        };
        return chain;
      },
      transaction: () => ({
        execute: async (fn: (trx: ReturnType<typeof buildDb>) => Promise<unknown>) => fn(ops),
      }),
    };
    return ops;
  }

  const dbObj = buildDb();
  return { platform: dbObj as never, tenant: () => dbObj as never, destroy: async () => undefined };
}

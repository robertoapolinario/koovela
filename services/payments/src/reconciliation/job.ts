import type { PaymentProvider } from '@koovela/platform-payments';
import type { DomainJob } from '@koovela/platform-runtime';
import { parseSchemaName } from '@koovela/platform-tenancy';
import { sql, type Kysely } from 'kysely';
import { sharedSpaces } from '../tenant-db.ts';
import { runReconciliation } from './run.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = Kysely<any>;

const DAY_MS = 86_400_000;
const missingTable = (e: { code?: string }): boolean =>
  e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR';

export interface ReconciliationJobOptions {
  /**
   * PSP cujo extrato é conciliado. Sem PSP real (T010, escolha comercial pendente), devolve `null` e a rodada
   * não acontece: conciliar com o provedor de teste em memória só geraria divergências falsas.
   */
  readonly provider?: (() => PaymentProvider | null) | undefined;
  readonly tenantDb?: ((tenantId: string) => Db) | undefined;
  readonly now?: (() => Date) | undefined;
}

/** Dia anterior (UTC) em AAAA-MM-DD: a rodada diária concilia o dia que terminou. */
export function previousDay(now: Date): string {
  return new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10);
}

/** Conciliação diária de todos os tenants (T051; REQ-PAG-072). Devolve o total de divergências novas. */
export function reconciliationDailyJob(opts: ReconciliationJobOptions = {}): DomainJob {
  const tenantDb = opts.tenantDb ?? ((t: string) => sharedSpaces().tenant(t) as Db);
  return {
    name: 'payments-reconciliation-daily',
    everyMs: DAY_MS,
    run: async (db) => {
      const provider = opts.provider ? opts.provider() : null;
      if (!provider) return 0;
      const runDate = previousDay(opts.now ? opts.now() : new Date());
      const rows = await sql<{
        s: string;
      }>`SELECT SCHEMA_NAME AS s FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE 't\\_%'`.execute(
        db as Db,
      );
      let total = 0;
      for (const { s } of rows.rows) {
        const tenantId = parseSchemaName(s);
        if (!tenantId) continue;
        try {
          const r = await runReconciliation(tenantDb(tenantId), provider, { tenantId, runDate });
          total += r.alreadyDone ? 0 : r.issues;
        } catch (e) {
          if (!missingTable(e as { code?: string })) throw e;
        }
      }
      return total;
    },
  };
}

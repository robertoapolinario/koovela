import type { PaymentProvider } from '@koovela/platform-payments';
import type { DomainJob } from '@koovela/platform-runtime';
import { parseSchemaName } from '@koovela/platform-tenancy';
import { sql, type Kysely } from 'kysely';
import { sharedSpaces } from '../tenant-db.ts';
import { recordReconciliationSnapshot } from '../metrics.ts';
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

/**
 * Início do prazo de 2 dias úteis (SC-005): uma divergência criada antes do instante devolvido está atrasada.
 * Conta só sábado e domingo como dias não úteis; feriados não entram (não há calendário de feriados na plataforma).
 */
export function staleCutoff(now: Date, businessDays = 2): Date {
  const d = new Date(now.getTime());
  let left = businessDays;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() - 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) left -= 1;
  }
  return d;
}

/** Abertas e atrasadas de um tenant. */
export async function countOpenIssues(db: Db, now: Date): Promise<{ open: number; stale: number }> {
  const row = await sql<{ open: number | string; stale: number | string | null }>`
    SELECT COUNT(*) AS open, COALESCE(SUM(created_at < ${staleCutoff(now)}), 0) AS stale
    FROM payments_reconciliation_issue WHERE state = 'open'
  `.execute(db);
  const r = row.rows[0];
  return { open: Number(r?.open ?? 0), stale: Number(r?.stale ?? 0) };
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
      const now = opts.now ? opts.now() : new Date();
      const runDate = previousDay(now);
      const rows = await sql<{
        s: string;
      }>`SELECT SCHEMA_NAME AS s FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE 't\\_%'`.execute(
        db as Db,
      );
      let total = 0;
      const snapshot = { open: 0, stale: 0 };
      for (const { s } of rows.rows) {
        const tenantId = parseSchemaName(s);
        if (!tenantId) continue;
        try {
          const r = await runReconciliation(tenantDb(tenantId), provider, { tenantId, runDate });
          total += r.alreadyDone ? 0 : r.issues;
          const c = await countOpenIssues(tenantDb(tenantId), now);
          snapshot.open += c.open;
          snapshot.stale += c.stale;
        } catch (e) {
          if (!missingTable(e as { code?: string })) throw e;
        }
      }
      recordReconciliationSnapshot(snapshot);
      return total;
    },
  };
}

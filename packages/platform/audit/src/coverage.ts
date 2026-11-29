import type { Kysely } from 'kysely';
import { AUDIT_EXCHANGE, type AuditRecordV1 } from './record.ts';

/**
 * Teste de cobertura de auditoria (spec 004, T013; REQ-AUD-001/006, SC-001). Cada domínio com ação
 * auditada escreve `src/audit-coverage.scenarios.ts`: um cenário por ação da matriz com
 * `audit_category` e rota no contrato, que executa a ação permitida no domínio real. O teste gerado
 * (`src/__generated__/audit-coverage.int.test.ts`) falha se faltar cenário (endpoint novo sem
 * auditoria) e confere exatamente um registro por alvo, todos com o mesmo `correlation_id` em lote.
 * As tentativas negadas são decididas e registradas no gateway (teste do plugin `authz`).
 */
export interface AuditHarness {
  /** Registros de auditoria do outbox do domínio, na ordem de gravação. */
  auditRecords(): Promise<AuditRecordV1[]>;
  stop(): Promise<void>;
}

/** Resultado de um cenário: quantos alvos a ação atingiu (lote) — padrão 1. */
export type ScenarioResult = { readonly targets?: number } | void;

export interface AuditCoverage<H extends AuditHarness> {
  setup(): Promise<H>;
  readonly scenarios: Readonly<Record<string, (h: H) => Promise<ScenarioResult>>>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readAuditOutbox(db: Kysely<any>, domain: string): Promise<AuditRecordV1[]> {
  const rows = (await db
    .selectFrom(`${domain}_outbox`)
    .select(['payload'])
    .where('exchange', '=', AUDIT_EXCHANGE)
    .orderBy('created_at')
    .orderBy('event_id')
    .execute()) as { payload: unknown }[];
  return rows.map((r) => {
    const env = (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { data: { record: AuditRecordV1 } };
    return env.data.record;
  });
}

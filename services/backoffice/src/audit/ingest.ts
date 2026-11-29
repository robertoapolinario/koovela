import type { Kysely } from 'kysely';
import { AUDIT_EVENT, AUDIT_EXCHANGE, chainHash, validateAuditRecord, type AuditRecordV1, type ChainedRecord } from '@koovela/platform-audit';
import { processOnce, type Envelope, type Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { BackofficeDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { recordIngestLag } from '../metrics.ts';
import { ipFromBin, ipToBin } from './ip.ts';

/**
 * Ingestor único da trilha (spec 004, T017; research R2/R3): consome a fila `backoffice.audit.ingest`
 * (canal `audit.records`, DLQ `backoffice.audit.ingest.dlq`), publicada pelo relay do outbox de cada
 * domínio. Nunca lê tabela de outro domínio (Princípio VII). Para cada registro:
 *   - valida o `audit-record.v1` e recusa dado pessoal (REQ-AUD-014);
 *   - confere que o `tenant_id` do registro é o do envelope do relay (REQ-AUD-015);
 *   - deduplica por `audit_id` no inbox, na mesma transação (REQ-AUD-004);
 *   - trava a cabeça da cadeia (único escritor), atribui `seq` contínuo e `hash` encadeado.
 */
export const INGEST_CONSUMER = 'audit.ingest';
export const INGEST_TOPOLOGY: Topology = { exchange: AUDIT_EXCHANGE, queue: 'backoffice.audit.ingest', bindings: [AUDIT_EVENT], dlq: 'backoffice.audit.ingest.dlq' };

export class AuditIngestRejected extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`registro de auditoria recusado: ${reason}`);
    this.reason = reason;
  }
}

/** Forma encadeada de um registro (igual na gravação e na verificação). */
export function chainedFrom(seq: number, r: AuditRecordV1): ChainedRecord {
  return {
    seq,
    audit_id: r.audit_id,
    occurred_at: new Date(r.occurred_at).toISOString(),
    category: r.category,
    action: r.action,
    result: r.result,
    actor_id: r.actor.id,
    actor_profile: r.actor.profile,
    tenant_id: r.tenant_id ?? null,
    support_session_id: r.support_session_id ?? null,
    target_type: r.target?.type ?? null,
    target_id: r.target?.id ?? null,
    justification: r.justification ?? null,
    ip: ipFromBin(ipToBin(r.ip)),
    request_id: r.request_id,
    correlation_id: r.correlation_id,
    source_domain: r.source_domain,
    details: r.details ?? {},
  };
}

/** A mesma forma, a partir da linha do banco (verificação diária, T025). */
export function chainedFromRow(row: Record<string, unknown>): ChainedRecord {
  const r = row as Record<string, unknown> & { seq: number | string; occurred_at: Date; details: unknown };
  const bin = (v: unknown) => (v ? binToUuid(v as Buffer) : null);
  return {
    seq: Number(r.seq),
    audit_id: binToUuid(r.audit_id as Buffer),
    occurred_at: r.occurred_at.toISOString(),
    category: String(r.category),
    action: String(r.action),
    result: String(r.result),
    actor_id: binToUuid(r.actor_id as Buffer),
    actor_profile: String(r.actor_profile),
    tenant_id: bin(r.tenant_id),
    support_session_id: bin(r.support_session_id),
    target_type: (r.target_type as string | null) ?? null,
    target_id: (r.target_id as string | null) ?? null,
    justification: (r.justification as string | null) ?? null,
    ip: ipFromBin((r.ip as Buffer | null) ?? null),
    request_id: binToUuid(r.request_id as Buffer),
    correlation_id: binToUuid(r.correlation_id as Buffer),
    source_domain: String(r.source_domain),
    details: (typeof r.details === 'string' ? JSON.parse(r.details) : (r.details ?? {})) as Record<string, unknown>,
  };
}

function recordFrom(env: Envelope): AuditRecordV1 {
  const data = env.data as { source_domain?: unknown; record?: unknown };
  if (!data.record || typeof data.record !== 'object') throw new AuditIngestRejected('sem registro');
  let record: AuditRecordV1;
  try {
    record = validateAuditRecord(data.record as AuditRecordV1);
  } catch (e) {
    throw new AuditIngestRejected((e as Error).message);
  }
  if (record.audit_id !== env.event_id) throw new AuditIngestRejected('audit_id difere do event_id do envelope');
  if (data.source_domain !== record.source_domain) throw new AuditIngestRejected('source_domain difere do envelope');
  if ((record.tenant_id ?? null) !== (env.tenant_id ?? null)) throw new AuditIngestRejected('tenant_id do registro difere do envelope');
  return record;
}

export async function ingestRecord(db: Kysely<BackofficeDb>, env: Envelope, now = new Date()): Promise<'appended' | 'duplicate'> {
  const record = recordFrom(env);
  const appended = await processOnce(db, DOMAIN, INGEST_CONSUMER, record.audit_id, async (t) => {
    const trx = t as unknown as Kysely<BackofficeDb>;
    const head = await trx.selectFrom('backoffice_audit_head').select(['last_seq', 'last_hash']).where('id', '=', 1).forUpdate().executeTakeFirstOrThrow();
    const seq = Number(head.last_seq) + 1;
    const chained = chainedFrom(seq, record);
    const hash = chainHash(head.last_hash, chained);
    await trx
      .insertInto('backoffice_audit_log')
      .values({
        seq,
        audit_id: uuidToBin(record.audit_id),
        prev_hash: head.last_hash,
        hash,
        occurred_at: new Date(chained.occurred_at),
        ingested_at: now,
        category: record.category,
        action: record.action,
        result: record.result,
        actor_id: uuidToBin(record.actor.id),
        actor_profile: record.actor.profile,
        tenant_id: record.tenant_id ? uuidToBin(record.tenant_id) : null,
        support_session_id: record.support_session_id ? uuidToBin(record.support_session_id) : null,
        target_type: chained.target_type,
        target_id: chained.target_id,
        justification: chained.justification,
        ip: ipToBin(record.ip),
        request_id: uuidToBin(record.request_id),
        correlation_id: uuidToBin(record.correlation_id),
        source_domain: record.source_domain,
        details: JSON.stringify(chained.details),
      })
      .execute();
    await trx.updateTable('backoffice_audit_head').set({ last_seq: seq, last_hash: hash, updated_at: now }).where('id', '=', 1).execute();
  });
  if (appended) recordIngestLag((now.getTime() - new Date(record.occurred_at).getTime()) / 1000);
  return appended ? 'appended' : 'duplicate';
}

/** Consumidor do `workers` (DomainModule.consumers). */
export const auditIngestConsumer = () => ({
  topology: INGEST_TOPOLOGY,
  handle: (db: Kysely<BackofficeDb>, env: Envelope) => ingestRecord(db, env),
});

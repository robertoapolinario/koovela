import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';

/**
 * Encadeamento da trilha (spec 004, T012; research R3; data-model.md `backoffice_audit_log.prev_hash`,
 * `backoffice_audit_log.hash`): `hash = SHA-256(prev_hash ‖ JCS(registro))`, com o JSON canônico da
 * RFC 8785. Alterar, remover ou reordenar qualquer registro muda todos os hashes seguintes.
 */
export const GENESIS_HASH = Buffer.alloc(32);

/** Conteúdo encadeado de um registro, igual na gravação e na verificação (a partir da linha do banco). */
export interface ChainedRecord {
  readonly seq: number;
  readonly audit_id: string;
  readonly occurred_at: string;
  readonly category: string;
  readonly action: string;
  readonly result: string;
  readonly actor_id: string;
  readonly actor_profile: string;
  readonly tenant_id: string | null;
  readonly support_session_id: string | null;
  readonly target_type: string | null;
  readonly target_id: string | null;
  readonly justification: string | null;
  readonly ip: string | null;
  readonly request_id: string;
  readonly correlation_id: string;
  readonly source_domain: string;
  readonly details: Record<string, unknown>;
}

export function canonicalJson(value: unknown): string {
  const out = canonicalize(value);
  if (out === undefined) throw new Error('registro sem forma canônica');
  return out;
}

export function chainHash(prev: Buffer, record: ChainedRecord): Buffer {
  return createHash('sha256').update(prev).update(canonicalJson(record), 'utf8').digest();
}

/** Raiz de Merkle (SHA-256, folha repetida quando o nível é ímpar) dos hashes do dia, para o selo. */
export function merkleRoot(hashes: readonly Buffer[]): Buffer {
  if (hashes.length === 0) return GENESIS_HASH;
  let level = [...hashes];
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const a = level[i] as Buffer;
      const b = level[i + 1] ?? a;
      next.push(createHash('sha256').update(a).update(b).digest());
    }
    level = next;
  }
  return level[0] as Buffer;
}

export interface ChainBreak {
  readonly seq: number;
  readonly reason: 'hash_mismatch' | 'prev_mismatch' | 'seq_gap';
}

/**
 * Confere uma sequência de linhas já ordenada por `seq`. Devolve o primeiro registro inconsistente
 * (REQ-AUD-011; US2 cenário 4), ou `null`.
 */
export function verifyChain(rows: readonly { record: ChainedRecord; prev_hash: Buffer; hash: Buffer }[], start: { prev: Buffer; seq: number }): ChainBreak | null {
  let prev = start.prev;
  let expectedSeq = start.seq;
  for (const r of rows) {
    if (r.record.seq !== expectedSeq) return { seq: Math.min(r.record.seq, expectedSeq), reason: 'seq_gap' };
    if (!r.prev_hash.equals(prev)) return { seq: r.record.seq, reason: 'prev_mismatch' };
    const h = chainHash(prev, r.record);
    if (!h.equals(r.hash)) return { seq: r.record.seq, reason: 'hash_mismatch' };
    prev = r.hash;
    expectedSeq += 1;
  }
  return null;
}

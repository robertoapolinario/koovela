import type { Kysely } from 'kysely';
import { canonicalJson, GENESIS_HASH, merkleRoot, verifyChain, type ChainBreak } from '@koovela/platform-audit';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import type { BackofficeDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { recordSeal, recordVerification } from '../metrics.ts';
import { chainedFromRow } from './ingest.ts';
import type { SealWriter } from './seal-writer.ts';

/**
 * Verificação diária da cadeia e selo (spec 004, T025; REQ-AUD-011/012; research R3; data-model.md
 * `backoffice_audit_seal.merkle_root`, `backoffice_audit_seal.last_hash`, `backoffice_audit_seal.status`,
 * `backoffice_audit_seal.attempts`). Recalcula a cadeia dos registros que entraram no dia (UTC, pela
 * ordem do `seq`), emendada no selo do dia anterior, e grava o selo (dia, faixa de `seq`, quantidade,
 * último hash e raiz de Merkle) no banco e fora dele. Quebra → `broken_seq`, evento
 * `backoffice.audit_chain.broken.v1` e alerta crítico; selo não gravado → nova tentativa na próxima
 * hora (a tarefa roda a cada hora) e alerta depois de 24 h.
 */
export const BACKOFFICE_EXCHANGE = 'backoffice.events';

export interface VerifyResult {
  readonly seal_date: string;
  readonly first_seq: number | null;
  readonly last_seq: number | null;
  readonly record_count: number;
  readonly broken_seq: number | null;
  readonly reason: ChainBreak['reason'] | null;
  readonly status: 'pending' | 'written' | 'failed';
  readonly external_uri: string | null;
}

/** `DATE` do MySQL vem como `Date` (meia-noite UTC) ou texto, conforme o driver. */
export const isoDate = (v: unknown): string => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

const dayBounds = (date: string) => {
  const from = new Date(`${date}T00:00:00.000Z`);
  return { from, to: new Date(from.getTime() + 86_400_000) };
};

export async function verifyDay(deps: { readonly db: Kysely<BackofficeDb>; readonly writer: SealWriter; readonly environment: string; readonly now?: () => Date }, date: string): Promise<VerifyResult> {
  const now = deps.now?.() ?? new Date();
  const { from, to } = dayBounds(date);
  const rows = await deps.db.selectFrom('backoffice_audit_log').selectAll().where('ingested_at', '>=', from).where('ingested_at', '<', to).orderBy('seq').execute();
  // Emenda com o dia anterior: o último registro antes do dia (ou a origem da cadeia).
  const before = await deps.db.selectFrom('backoffice_audit_log').select(['seq', 'hash']).where('ingested_at', '<', from).orderBy('seq', 'desc').limit(1).executeTakeFirst();
  const start = before ? { prev: before.hash, seq: Number(before.seq) + 1 } : { prev: GENESIS_HASH, seq: rows.length ? Math.min(1, Number(rows[0]?.seq)) : 1 };
  const chained = rows.map((r) => ({ record: chainedFromRow(r as unknown as Record<string, unknown>), prev_hash: r.prev_hash, hash: r.hash }));
  const broken = verifyChain(chained, start);
  // Remoção no fim do dia aparece como salto para o primeiro registro do dia seguinte.
  const next = rows.length ? await deps.db.selectFrom('backoffice_audit_log').select(['seq', 'prev_hash']).where('seq', '>', Number(rows.at(-1)?.seq)).orderBy('seq').limit(1).executeTakeFirst() : undefined;
  const tailBreak: ChainBreak | null =
    !broken && next && rows.length && (Number(next.seq) !== Number(rows.at(-1)?.seq) + 1 || !next.prev_hash.equals(rows.at(-1)?.hash as Buffer)) ? { seq: Number(rows.at(-1)?.seq), reason: 'seq_gap' } : null;
  const brk = broken ?? tailBreak;

  const first = rows.length ? Number(rows[0]?.seq) : null;
  const last = rows.length ? Number(rows.at(-1)?.seq) : null;
  const lastHash = rows.length ? (rows.at(-1)?.hash as Buffer) : null;
  const root = merkleRoot(rows.map((r) => r.hash));
  await deps.db
    .insertInto('backoffice_audit_seal')
    .values({ seal_date: date, first_seq: first, last_seq: last, record_count: rows.length, last_hash: lastHash, merkle_root: root, external_uri: null, written_at: null, status: 'pending', attempts: 0, broken_seq: brk?.seq ?? null, verified_at: now })
    .onDuplicateKeyUpdate({ first_seq: first, last_seq: last, record_count: rows.length, last_hash: lastHash, merkle_root: root, broken_seq: brk?.seq ?? null, verified_at: now })
    .execute();
  recordVerification(brk ? 'broken' : 'ok');
  await deps.db.transaction().execute(async (trx) => {
    const event = brk ? 'backoffice.audit_chain.broken.v1' : 'backoffice.audit_chain.verified.v1';
    await enqueue(trx, DOMAIN, BACKOFFICE_EXCHANGE, createEnvelope({ event_type: event, data: { seal_date: date, first_seq: first, last_seq: last, record_count: rows.length, last_hash: lastHash?.toString('hex') ?? null, first_broken_seq: brk?.seq ?? null }, correlation_id: newId(), actor: { type: 'system', id: DOMAIN }, tenant_id: null }));
  });

  // O selo só é gravado fora do banco quando a cadeia confere (um selo de cadeia quebrada provaria o adulterado).
  const seal = await deps.db.selectFrom('backoffice_audit_seal').selectAll().where('seal_date', '=', date).executeTakeFirstOrThrow();
  if (brk) return result(date, seal, brk);
  if (seal.status === 'written') return result(date, seal, null);
  const body = canonicalJson({ seal_date: date, environment: deps.environment, first_seq: first, last_seq: last, record_count: rows.length, last_hash: lastHash?.toString('hex') ?? null, merkle_root: root.toString('hex'), verified_at: now.toISOString() });
  try {
    const uri = await deps.writer.write(`seals/${deps.environment}/${date}.json`, body);
    await deps.db.updateTable('backoffice_audit_seal').set({ status: 'written', external_uri: uri, written_at: now, attempts: Number(seal.attempts) + 1 }).where('seal_date', '=', date).execute();
    recordSeal('written');
  } catch {
    await deps.db.updateTable('backoffice_audit_seal').set({ status: 'failed', attempts: Number(seal.attempts) + 1 }).where('seal_date', '=', date).execute();
    recordSeal('failed');
  }
  return result(date, await deps.db.selectFrom('backoffice_audit_seal').selectAll().where('seal_date', '=', date).executeTakeFirstOrThrow(), null);
}

function result(date: string, s: { first_seq: number | null; last_seq: number | null; record_count: number; status: 'pending' | 'written' | 'failed'; external_uri: string | null; broken_seq: number | null }, brk: ChainBreak | null): VerifyResult {
  return {
    seal_date: date,
    first_seq: s.first_seq === null ? null : Number(s.first_seq),
    last_seq: s.last_seq === null ? null : Number(s.last_seq),
    record_count: Number(s.record_count),
    broken_seq: brk?.seq ?? (s.broken_seq === null ? null : Number(s.broken_seq)),
    reason: brk?.reason ?? null,
    status: s.status,
    external_uri: s.external_uri,
  };
}

/**
 * Tarefa do `workers` (a cada hora): verifica e sela o dia anterior e tenta de novo os selos que não
 * foram gravados nos últimos 7 dias (edge case "selo diário não gravado fora da OCI").
 */
export async function sealPending(deps: Parameters<typeof verifyDay>[0]): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const pending = await deps.db.selectFrom('backoffice_audit_seal').select('seal_date').where('status', '!=', 'written').where('broken_seq', 'is', null).execute();
  const dates = new Set([yesterday, ...pending.map((p) => isoDate(p.seal_date))].filter((d) => d >= new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10)));
  for (const d of dates) await verifyDay(deps, d);
  return dates.size;
}

/** Selos diários (GET /v1/admin/audit/seals; só SRE). */
export async function listSeals(db: Kysely<BackofficeDb>, from?: string, to?: string): Promise<unknown[]> {
  let q = db.selectFrom('backoffice_audit_seal').selectAll().orderBy('seal_date', 'desc').limit(400);
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) q = q.where('seal_date', '>=', from);
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) q = q.where('seal_date', '<=', to);
  return (await q.execute()).map((s) => ({
    seal_date: isoDate(s.seal_date),
    first_seq: s.first_seq === null ? null : Number(s.first_seq),
    last_seq: s.last_seq === null ? null : Number(s.last_seq),
    record_count: Number(s.record_count),
    last_hash: s.last_hash?.toString('hex') ?? null,
    merkle_root: s.merkle_root?.toString('hex') ?? null,
    external_uri: s.external_uri,
    written_at: s.written_at ? new Date(s.written_at).toISOString() : null,
    status: s.status,
    attempts: Number(s.attempts),
  }));
}

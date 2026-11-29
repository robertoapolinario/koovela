import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { BackofficeCrypto } from '../crypto.ts';
import { jsonOf, type BackofficeDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { BACKOFFICE_EXCHANGE, isoDate } from './verify.ts';
import { createQuery, page, recordAccess, type AuditFilters, type AuditItem, type QueryView, type SearchDeps, type Viewer, type ViewerProfile } from './search.ts';

/**
 * Exportação da trilha (spec 004, T046; REQ-AUD-025; data-model.md `backoffice_audit_query.justification`,
 * `backoffice_audit_query.expires_at`): justificativa obrigatória; CSV dos registros e JSON de prova
 * (hash e hash anterior de cada registro e os selos do intervalo); o arquivo é cifrado antes do envio,
 * com chave por exportação guardada só no banco (cifrada pelo anel do `backoffice`), num bucket separado
 * dos selos, com ciclo de vida que apaga em 24 h; o link expira em 24 h e `result_uri` é limpo (CONST IV).
 */
export interface ExportStore {
  put(key: string, body: Buffer): Promise<string>;
  get(key: string): Promise<Buffer>;
}

export function s3ExportStore(client: S3Client, bucket: string): ExportStore {
  return {
    async put(key, body) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'application/octet-stream' }));
      return `s3://${bucket}/${key}`;
    },
    async get(key) {
      const r = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      return Buffer.from(await (r.Body as { transformToByteArray(): Promise<Uint8Array> }).transformToByteArray());
    },
  };
}

const PII = /[^\s@]+@[^\s@]+\.[^\s@]+|\d{3}\.?\d{3}\.?\d{3}-?\d{2}/;

export async function requestExport(deps: SearchDeps, v: Viewer, f: AuditFilters, justification: string): Promise<QueryView> {
  const j = justification.trim();
  if (j.length < 10 || j.length > 500) throw new AppError('audit.justification_required', 400);
  if (PII.test(j)) throw new AppError('audit.justification_required', 400, { vars: { reason: 'pii' } });
  if (v.profile !== 'sre' && v.profile !== 'finance_ops') throw new AppError('authz.forbidden', 403);
  const now = deps.now?.() ?? new Date();
  await recordAccess(deps.db, v, 'audit.export', { filters: f, justification: j }, now);
  return createQuery(deps.db, v, 'export', f, j, now);
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const COLUMNS: (keyof AuditItem)[] = ['seq', 'occurred_at', 'category', 'action', 'result', 'actor_id', 'actor_profile', 'tenant_id', 'support_session_id', 'target_type', 'target_id', 'justification', 'ip', 'request_id', 'correlation_id', 'source_domain', 'details', 'hash'];

function encrypt(plain: Buffer): { key: Buffer; body: Buffer } {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { key, body: Buffer.concat([iv, c.getAuthTag(), ct]) };
}
function decrypt(key: Buffer, body: Buffer): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, body.subarray(0, 12));
  d.setAuthTag(body.subarray(12, 28));
  return Buffer.concat([d.update(body.subarray(28)), d.final()]);
}

/** Tarefa do `workers`: gera as exportações pendentes e expira as vencidas. */
export async function runPendingExports(deps: SearchDeps & { readonly store: ExportStore; readonly crypto: () => Promise<BackofficeCrypto>; readonly environment: string }): Promise<number> {
  const now = deps.now?.() ?? new Date();
  // Vencidas: link inválido e referência ao objeto limpa (o ciclo de vida do bucket apaga o objeto).
  await deps.db.updateTable('backoffice_audit_query').set({ status: 'expired', result_uri: null, result_key: null }).where('kind', '=', 'export').where('expires_at', '<=', now).where('status', '!=', 'expired').execute();
  const pending = await deps.db.selectFrom('backoffice_audit_query').selectAll().where('kind', '=', 'export').where('status', '=', 'pending').limit(3).execute();
  const crypto = await deps.crypto();
  for (const q of pending) {
    const v: Viewer = { accountId: binToUuid(q.actor_id), profile: q.actor_profile as ViewerProfile, ip: '0.0.0.0', requestId: newId(), correlationId: newId() };
    const f = jsonOf<AuditFilters>(q.filters);
    try {
      const items: AuditItem[] = [];
      let cursor: string | undefined;
      do {
        const p = await page({ ...deps, pageSize: 1000 }, v, f, cursor);
        items.push(...p.items);
        cursor = p.next_cursor ?? undefined;
      } while (cursor);
      items.sort((a, b) => a.seq - b.seq);
      const csv = [COLUMNS.join(','), ...items.map((i) => COLUMNS.map((c) => csvCell(i[c])).join(','))].join('\n');
      const from = f.from.slice(0, 10);
      const to = f.to.slice(0, 10);
      const seals = await deps.db.selectFrom('backoffice_audit_seal').selectAll().where('seal_date', '>=', from).where('seal_date', '<=', to).orderBy('seal_date').execute();
      const proof = {
        algorithm: 'hash = SHA-256(prev_hash ‖ JCS(registro)), RFC 8785',
        records: items.map((i) => ({ seq: i.seq, hash: i.hash })),
        seals: seals.map((s) => ({ seal_date: isoDate(s.seal_date), first_seq: s.first_seq, last_seq: s.last_seq, record_count: s.record_count, last_hash: s.last_hash?.toString('hex') ?? null, merkle_root: s.merkle_root?.toString('hex') ?? null, external_uri: s.external_uri })),
      };
      const { key, body } = encrypt(Buffer.from(JSON.stringify({ csv, proof })));
      const uri = await deps.store.put(`exports/${deps.environment}/${binToUuid(q.query_id)}.enc`, body);
      await deps.db.updateTable('backoffice_audit_query').set({ status: 'ready', result_uri: uri, result_key: crypto.seal('backoffice_audit_query.result_key', key.toString('base64')), record_count: items.length }).where('query_id', '=', q.query_id).execute();
      await deps.db.transaction().execute(async (trx) => {
        await enqueue(trx, DOMAIN, BACKOFFICE_EXCHANGE, createEnvelope({ event_type: 'backoffice.audit.exported.v1', data: { query_id: binToUuid(q.query_id), actor_id: v.accountId, record_count: items.length }, correlation_id: newId(), actor: { type: 'user', id: v.accountId }, tenant_id: null }));
      });
    } catch {
      await deps.db.updateTable('backoffice_audit_query').set({ status: 'failed' }).where('query_id', '=', q.query_id).execute();
    }
  }
  return pending.length;
}

/** Download da exportação pronta, só por quem pediu e dentro das 24 h. */
export async function downloadExport(deps: { readonly db: Kysely<BackofficeDb>; readonly store: ExportStore; readonly crypto: () => Promise<BackofficeCrypto>; readonly now?: () => Date }, v: Viewer, queryId: string): Promise<{ csv: string; proof: unknown }> {
  const q = await deps.db.selectFrom('backoffice_audit_query').selectAll().where('query_id', '=', uuidToBin(queryId)).where('actor_id', '=', uuidToBin(v.accountId)).where('kind', '=', 'export').executeTakeFirst();
  if (!q) throw new AppError('platform.not_found', 404);
  const now = deps.now?.() ?? new Date();
  if (!q.expires_at || new Date(q.expires_at) <= now || q.status === 'expired') throw new AppError('platform.not_found', 404);
  if (q.status !== 'ready' || !q.result_uri || !q.result_key) throw new AppError('audit.query_not_ready', 409);
  const key = Buffer.from((await deps.crypto()).open('backoffice_audit_query.result_key', q.result_key), 'base64');
  const objectKey = q.result_uri.replace(/^s3:\/\/[^/]+\//, '');
  return JSON.parse(decrypt(key, await deps.store.get(objectKey)).toString('utf8')) as { csv: string; proof: unknown };
}

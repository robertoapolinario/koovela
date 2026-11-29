import { sql, type Kysely, type SelectQueryBuilder } from 'kysely';
import { enqueueAuditRecord, toAuditRecord, type AuditEntry } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { BackofficeCrypto } from '../crypto.ts';
import { jsonOf, type AuditCategory, type BackofficeDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { ipFromBin, truncateIp } from './ip.ts';
import { displayNames } from './subjects.ts';

/**
 * Pesquisa da trilha (spec 004, T045; REQ-AUD-015/021..026; data-model.md `backoffice_audit_query.kind`,
 * `backoffice_audit_query.status`, `backoffice_audit_log.ip`):
 *   - recorte por perfil (REQ-AUD-023): SRE (e DPO com concessão vigente) vê tudo; Fin/Ops, as categorias
 *     financeiras; Suporte, os próprios registros e os das sessões de suporte em que esteve; Growth, os
 *     próprios; o Proprietário, todo o próprio tenant (REQ-AUD-027);
 *   - até `AUDIT_SYNC_QUERY_MAX_DAYS` (90) dias, síncrona e paginada por `seq` (mais novo primeiro);
 *     acima disso, consulta assíncrona no `workers`, com aviso na própria G10 (REQ-AUD-022);
 *   - IP completo só para o SRE (REQ-AUD-026);
 *   - toda consulta gera registro `audit_access` na própria trilha (REQ-AUD-024).
 */
export type ViewerProfile = 'sre' | 'finance_ops' | 'support' | 'growth' | 'owner';
export interface Viewer {
  readonly accountId: string;
  readonly profile: ViewerProfile;
  /** Proprietário: o tenant da credencial (nunca do cliente). */
  readonly tenantId?: string | null;
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
}

export interface AuditFilters {
  readonly from: string;
  readonly to: string;
  readonly tenant_id?: string | undefined;
  readonly actor_id?: string | undefined;
  readonly actor_profile?: string | undefined;
  readonly action?: string | undefined;
  readonly category?: AuditCategory | undefined;
  readonly target_id?: string | undefined;
  readonly support_session_id?: string | undefined;
  readonly result?: 'allowed' | 'denied' | undefined;
  readonly correlation_id?: string | undefined;
  readonly branch_id?: string | undefined;
  readonly support_only?: boolean | undefined;
}

export interface AuditItem {
  readonly seq: number;
  readonly audit_id: string;
  readonly occurred_at: string;
  readonly category: AuditCategory;
  readonly action: string;
  readonly result: 'allowed' | 'denied';
  readonly actor_id: string;
  readonly actor_profile: string;
  readonly actor_display_name: string | null;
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
  readonly hash: string;
}

export interface AuditPage {
  readonly ingested_until: string | null;
  readonly next_cursor: string | null;
  readonly items: AuditItem[];
}

export interface SearchDeps {
  readonly db: Kysely<BackofficeDb>;
  readonly crypto: () => Promise<BackofficeCrypto>;
  readonly maxSyncDays: number;
  readonly pageSize?: number;
  readonly now?: () => Date;
}

const DAY = 86_400_000;
type Q = SelectQueryBuilder<BackofficeDb, 'backoffice_audit_log', object>;

/** Há concessão de DPO vigente para a conta? (REQ-AUD-023) */
export async function dpoActive(db: Kysely<BackofficeDb>, accountId: string, now = new Date()): Promise<boolean> {
  return Boolean(await db.selectFrom('backoffice_dpo_grant').select('grant_id').where('account_id', '=', uuidToBin(accountId)).where('expires_at', '>', now).executeTakeFirst());
}

function range(f: AuditFilters): { from: Date; to: Date; days: number } {
  const from = new Date(f.from);
  const to = new Date(f.to);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) throw new AppError('audit.range_invalid', 400);
  return { from, to, days: (to.getTime() - from.getTime()) / DAY };
}

/** Recorte por perfil, aplicado sempre no domínio, além da matriz na borda. */
async function scoped(deps: SearchDeps, v: Viewer, q: Q): Promise<Q> {
  if (v.profile === 'owner') {
    if (!v.tenantId) throw new AppError('authz.forbidden', 403);
    return q.where('tenant_id', '=', uuidToBin(v.tenantId));
  }
  if (v.profile === 'sre' || (await dpoActive(deps.db, v.accountId, deps.now?.()))) return q;
  if (v.profile === 'finance_ops') return q.where('category', '=', 'financial');
  const me = uuidToBin(v.accountId);
  if (v.profile === 'support') {
    return q.where((eb) =>
      eb.or([
        eb('actor_id', '=', me),
        eb('support_session_id', 'in', eb.selectFrom('backoffice_audit_log as s').select('s.support_session_id').where('s.actor_id', '=', me).where('s.support_session_id', 'is not', null)),
      ]),
    );
  }
  return q.where('actor_id', '=', me);
}

function filtered(q: Q, f: AuditFilters, r: { from: Date; to: Date }): Q {
  let out = q.where('occurred_at', '>=', r.from).where('occurred_at', '<', r.to);
  const bin = (v: string) => uuidToBin(v);
  if (f.tenant_id) out = out.where('tenant_id', '=', bin(f.tenant_id));
  if (f.actor_id) out = out.where('actor_id', '=', bin(f.actor_id));
  if (f.actor_profile) out = out.where('actor_profile', '=', f.actor_profile);
  if (f.action) out = out.where('action', '=', f.action);
  if (f.category) out = out.where('category', '=', f.category);
  if (f.target_id) out = out.where('target_id', '=', f.target_id);
  if (f.support_session_id) out = out.where('support_session_id', '=', bin(f.support_session_id));
  if (f.result) out = out.where('result', '=', f.result);
  if (f.correlation_id) out = out.where('correlation_id', '=', bin(f.correlation_id));
  if (f.support_only) out = out.where('support_session_id', 'is not', null);
  if (f.branch_id) out = out.where(sql<string>`JSON_UNQUOTE(JSON_EXTRACT(details, '$.branch_id'))`, '=', f.branch_id);
  return out;
}

/** Registro `audit_access` de toda consulta e exportação (REQ-AUD-024). */
export async function recordAccess(db: Kysely<BackofficeDb>, v: Viewer, action: 'audit.search' | 'audit.export' | 'tenant_audit.search', details: Record<string, unknown>, now = new Date()): Promise<void> {
  const entry: AuditEntry = {
    category: 'audit_access',
    action,
    result: 'allowed',
    actor: { id: v.accountId, profile: v.profile },
    tenantId: v.profile === 'owner' ? (v.tenantId ?? null) : null,
    ip: v.ip,
    requestId: v.requestId,
    correlationId: v.correlationId,
    details,
    occurredAt: now,
  };
  await enqueueAuditRecord(db, DOMAIN, toAuditRecord(DOMAIN, entry));
}

export async function page(deps: SearchDeps, v: Viewer, f: AuditFilters, cursor?: string): Promise<AuditPage> {
  const r = range(f);
  const size = deps.pageSize ?? 50;
  let q = filtered(await scoped(deps, v, deps.db.selectFrom('backoffice_audit_log') as unknown as Q), f, r);
  if (cursor) {
    // Cursor opaco `<occurred_at em ms>.<seq>`: a ordem é (occurred_at, seq) decrescente, para que cada
    // filtro use o índice que termina em `occurred_at` (tenant, ator, ação, tempo) em vez de varrer a
    // chave primária para trás (T043: p95 de 6,9 s com 10 milhões de registros ordenando só por seq).
    const m = /^(\d{1,15})\.(\d{1,19})$/.exec(cursor);
    if (!m) throw new AppError('platform.validation_failed', 400, { errors: [{ pointer: '/query/cursor', code: 'cursor' }] });
    const at = new Date(Number(m[1]));
    const seq = Number(m[2]);
    q = q.where((eb) => eb.or([eb('occurred_at', '<', at), eb.and([eb('occurred_at', '=', at), eb('seq', '<', seq)])]));
  }
  const rows = await q.selectAll().orderBy('occurred_at', 'desc').orderBy('seq', 'desc').limit(size + 1).execute();
  const more = rows.length > size;
  const slice = rows.slice(0, size);
  const names = await displayNames(deps.db, await deps.crypto(), slice.map((x) => binToUuid(x.actor_id)));
  const head = await deps.db.selectFrom('backoffice_audit_head').select('updated_at').executeTakeFirst();
  const fullIp = v.profile === 'sre';
  return {
    ingested_until: head ? new Date(head.updated_at).toISOString() : null,
    next_cursor: more && slice.length ? `${new Date((slice.at(-1) as { occurred_at: Date }).occurred_at).getTime()}.${String(slice.at(-1)?.seq)}` : null,
    items: slice.map((x) => {
      const ip = ipFromBin(x.ip);
      const actor = binToUuid(x.actor_id);
      return {
        seq: Number(x.seq),
        audit_id: binToUuid(x.audit_id),
        occurred_at: new Date(x.occurred_at).toISOString(),
        category: x.category,
        action: x.action,
        result: x.result,
        actor_id: actor,
        actor_profile: x.actor_profile,
        actor_display_name: names.get(actor) ?? null,
        tenant_id: x.tenant_id ? binToUuid(x.tenant_id) : null,
        support_session_id: x.support_session_id ? binToUuid(x.support_session_id) : null,
        target_type: x.target_type,
        target_id: x.target_id,
        justification: x.justification,
        ip: fullIp ? ip : truncateIp(ip),
        request_id: binToUuid(x.request_id),
        correlation_id: binToUuid(x.correlation_id),
        source_domain: x.source_domain,
        details: x.details ? jsonOf<Record<string, unknown>>(x.details) : {},
        hash: x.hash.toString('hex'),
      };
    }),
  };
}

export type SearchOutcome = { readonly kind: 'page'; readonly page: AuditPage } | { readonly kind: 'async'; readonly query: QueryView };

export interface QueryView {
  readonly query_id: string;
  readonly kind: 'search' | 'export';
  readonly status: 'pending' | 'ready' | 'failed' | 'expired';
  readonly created_at: string;
  readonly expires_at: string | null;
  readonly result_url: string | null;
  readonly record_count: number | null;
}

/** Pesquisa da G10 (`searchAudit`): síncrona até o limite; acima, cria a consulta assíncrona. */
export async function searchAudit(deps: SearchDeps, v: Viewer, f: AuditFilters, cursor?: string): Promise<SearchOutcome> {
  const r = range(f);
  const now = deps.now?.() ?? new Date();
  await recordAccess(deps.db, v, v.profile === 'owner' ? 'tenant_audit.search' : 'audit.search', { filters: f, ...(cursor ? { cursor } : {}) }, now);
  if (r.days > deps.maxSyncDays && v.profile !== 'owner') return { kind: 'async', query: await createQuery(deps.db, v, 'search', f, null, now) };
  return { kind: 'page', page: await page(deps, v, f, cursor) };
}

export async function createQuery(db: Kysely<BackofficeDb>, v: Viewer, kind: 'search' | 'export', f: AuditFilters, justification: string | null, now = new Date()): Promise<QueryView> {
  const id = newId();
  await db
    .insertInto('backoffice_audit_query')
    .values({ query_id: uuidToBin(id), actor_id: uuidToBin(v.accountId), actor_profile: v.profile, kind, filters: JSON.stringify(f), justification, status: 'pending', result_uri: null, result_key: null, record_count: null, created_at: now, expires_at: kind === 'export' ? new Date(now.getTime() + DAY) : null })
    .execute();
  return { query_id: id, kind, status: 'pending', created_at: now.toISOString(), expires_at: kind === 'export' ? new Date(now.getTime() + DAY).toISOString() : null, result_url: null, record_count: null };
}

export function queryView(r: Record<string, unknown>, downloadPath: (id: string) => string): QueryView {
  const id = binToUuid(r.query_id as Buffer);
  const expired = r.expires_at ? new Date(r.expires_at as Date) < new Date() : false;
  const status = (expired && r.kind === 'export' ? 'expired' : r.status) as QueryView['status'];
  return {
    query_id: id,
    kind: r.kind as 'search' | 'export',
    status,
    created_at: new Date(r.created_at as unknown as Date).toISOString(),
    expires_at: r.expires_at ? new Date(r.expires_at as Date).toISOString() : null,
    result_url: r.kind === 'export' && status === 'ready' ? downloadPath(id) : null,
    record_count: r.record_count === null ? null : Number(r.record_count),
  };
}

/** Consultas da pessoa (aviso de pronta na G10). */
export async function listQueries(db: Kysely<BackofficeDb>, v: Viewer, downloadPath: (id: string) => string): Promise<QueryView[]> {
  const rows = await db.selectFrom('backoffice_audit_query').selectAll().where('actor_id', '=', uuidToBin(v.accountId)).orderBy('created_at', 'desc').limit(20).execute();
  return rows.map((r) => queryView(r as unknown as Record<string, unknown>, downloadPath));
}

/** Resultado de uma consulta assíncrona pronta, paginado (só de quem pediu). */
export async function queryPage(deps: SearchDeps, v: Viewer, queryId: string, cursor?: string): Promise<AuditPage> {
  const q = await deps.db.selectFrom('backoffice_audit_query').selectAll().where('query_id', '=', uuidToBin(queryId)).where('actor_id', '=', uuidToBin(v.accountId)).executeTakeFirst();
  if (!q || q.kind !== 'search') throw new AppError('platform.not_found', 404);
  if (q.status !== 'ready') throw new AppError('audit.query_not_ready', 409);
  return page(deps, v, jsonOf<AuditFilters>(q.filters), cursor);
}

/** Tarefa do `workers`: prepara as consultas assíncronas (conta os registros e marca prontas). */
export async function runPendingSearches(deps: SearchDeps): Promise<number> {
  const pending = await deps.db.selectFrom('backoffice_audit_query').selectAll().where('kind', '=', 'search').where('status', '=', 'pending').limit(5).execute();
  for (const q of pending) {
    const v: Viewer = { accountId: binToUuid(q.actor_id), profile: q.actor_profile as ViewerProfile, ip: '0.0.0.0', requestId: newId(), correlationId: newId() };
    const f = jsonOf<AuditFilters>(q.filters);
    try {
      const counted = await filtered(await scoped(deps, v, deps.db.selectFrom('backoffice_audit_log') as unknown as Q), f, range(f))
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .executeTakeFirstOrThrow();
      await deps.db.updateTable('backoffice_audit_query').set({ status: 'ready', record_count: Number((counted as { n: number }).n) }).where('query_id', '=', q.query_id).execute();
    } catch {
      await deps.db.updateTable('backoffice_audit_query').set({ status: 'failed' }).where('query_id', '=', q.query_id).execute();
    }
  }
  return pending.length;
}

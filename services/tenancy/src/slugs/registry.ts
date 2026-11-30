import { sql, type Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, globalKey, uuidToBin } from '@koovela/platform-tenancy';
import type { SlugState, TenancyDb } from '../db.ts';
import type { Spaces } from '../tenant-db.ts';
import { candidates, normalizeSlug, slugProblem, type SlugReason, type TermLists } from './normalize.ts';

/**
 * Registro global de slugs (spec 005, T013; research R2; data-model.md `tenancy_slug_registry.*`):
 *   - reservar é um `INSERT` (a PK resolve a corrida de dois negócios: só um vence);
 *   - o registro é feito ANTES do negócio no schema do tenant; reservas `reserved` sem negócio há mais
 *     de 30 min são apagadas por um job (`active`, `redirect` e `blocked` nunca são apagados);
 *   - publicar ativa (`reserved` → `active`, idempotente, só para o mesmo negócio);
 *   - `redirect` e `blocked` nunca voltam a `reserved` para outro negócio (REQ-NEG-042);
 *   - a projeção `koovela_projections.tenancy_business_slug` (lida pelo gateway) acompanha por evento,
 *     e o cache `slug:{slug}` do gateway é apagado (`applyProjection`).
 */
export const ORPHAN_AFTER_MS = 30 * 60_000;
const TERMS_TTL_MS = 60_000;

let termsCache: { at: number; lists: TermLists } | undefined;
export async function termLists(db: Kysely<TenancyDb>, now = Date.now()): Promise<TermLists> {
  if (termsCache && now - termsCache.at < TERMS_TTL_MS) return termsCache.lists;
  const rows = await db.selectFrom('tenancy_reserved_term').select(['term', 'kind']).execute();
  const lists = { reserved: new Set(rows.filter((r) => r.kind !== 'offensive').map((r) => r.term)), offensive: new Set(rows.filter((r) => r.kind === 'offensive').map((r) => r.term)) };
  termsCache = { at: now, lists };
  return lists;
}
export const resetTermsCache = () => {
  termsCache = undefined;
};

export interface Availability {
  readonly available: boolean;
  readonly reason: SlugReason | null;
  readonly suggestions: string[];
}

async function taken(db: Kysely<TenancyDb>, slugs: readonly string[]): Promise<Set<string>> {
  if (slugs.length === 0) return new Set();
  const rows = await db.selectFrom('tenancy_slug_registry').select('slug').where('slug', 'in', slugs).execute();
  return new Set(rows.map((r) => r.slug));
}

/** Disponibilidade com até 5 sugestões livres (REQ-NEG-040; US3 cenários 1 e 2). */
export async function checkSlug(db: Kysely<TenancyDb>, raw: string, extras: readonly string[] = []): Promise<Availability> {
  const slug = normalizeSlug(raw);
  const terms = await termLists(db);
  const problem = slug === raw ? slugProblem(slug, terms) : 'invalid_format';
  const busy = problem ? new Set<string>() : await taken(db, [slug]);
  const reason: SlugReason | null = problem ?? (busy.has(slug) ? 'taken' : null);
  if (!reason) return { available: true, reason: null, suggestions: [] };
  const pool = candidates(slug || raw, extras, 12).filter((c) => !slugProblem(c, terms));
  const used = await taken(db, pool);
  return { available: false, reason, suggestions: pool.filter((c) => !used.has(c)).slice(0, 5) };
}

const isDup = (e: unknown) => (e as { code?: string }).code === 'ER_DUP_ENTRY';

/** Reserva o slug para um negócio (antes de criá-lo). Ocupado → 409 com sugestões. */
export async function reserveSlug(db: Kysely<TenancyDb>, input: { readonly slug: string; readonly tenantId: string; readonly businessId: string }): Promise<void> {
  const check = await checkSlug(db, input.slug);
  if (!check.available) throw new AppError(check.reason === 'taken' ? 'tenancy.slug_taken' : 'tenancy.slug_invalid', check.reason === 'taken' ? 409 : 422, { vars: { reason: check.reason ?? '', suggestions: check.suggestions.join(', ') } });
  try {
    await db.insertInto('tenancy_slug_registry').values({ slug: input.slug, tenant_id: uuidToBin(input.tenantId), business_id: uuidToBin(input.businessId), state: 'reserved', redirect_to: null, changed_by: null, change_reason: null, changed_at: null }).execute();
  } catch (e) {
    if (!isDup(e)) throw e;
    // Mesmo negócio pedindo de novo (repetição idempotente) é aceito; outro negócio perde a corrida.
    const row = await db.selectFrom('tenancy_slug_registry').select(['tenant_id', 'business_id', 'state']).where('slug', '=', input.slug).executeTakeFirst();
    if (row?.state === 'reserved' && row.business_id && binToUuid(row.business_id) === input.businessId) return;
    const again = await checkSlug(db, input.slug);
    throw new AppError('tenancy.slug_taken', 409, { vars: { reason: 'taken', suggestions: again.suggestions.join(', ') } });
  }
}

/** Troca o slug ainda em rascunho (REQ-NEG-041: só antes de publicar): reserva o novo e libera o antigo. */
export async function replaceDraftSlug(db: Kysely<TenancyDb>, input: { readonly oldSlug: string; readonly newSlug: string; readonly tenantId: string; readonly businessId: string }): Promise<void> {
  if (input.oldSlug === input.newSlug) return;
  await reserveSlug(db, { slug: input.newSlug, tenantId: input.tenantId, businessId: input.businessId });
  await db.deleteFrom('tenancy_slug_registry').where('slug', '=', input.oldSlug).where('state', '=', 'reserved').where('business_id', '=', uuidToBin(input.businessId)).execute();
}

/** Publicação: `reserved` → `active` (idempotente). Outro dono ou estado inesperado → 409. */
export async function activateSlug(db: Kysely<TenancyDb>, input: { readonly slug: string; readonly businessId: string }): Promise<void> {
  const row = await db.selectFrom('tenancy_slug_registry').select(['business_id', 'state']).where('slug', '=', input.slug).executeTakeFirst();
  if (!row?.business_id || binToUuid(row.business_id) !== input.businessId) throw new AppError('tenancy.slug_taken', 409);
  if (row.state === 'active') return;
  if (row.state !== 'reserved') throw new AppError('tenancy.slug_taken', 409);
  await db.updateTable('tenancy_slug_registry').set({ state: 'active' }).where('slug', '=', input.slug).where('state', '=', 'reserved').execute();
}

export interface ProjectionRow {
  readonly slug: string;
  readonly tenantId: string;
  readonly businessId: string | null;
  readonly state: SlugState;
  readonly redirectTo: string | null;
}

/** Projeção lida pelo gateway + apagar o cache `slug:{slug}` (research R2). Idempotente. */
export async function applyProjection(spaces: Pick<Spaces, 'projections'>, rows: readonly ProjectionRow[], dropCache?: (keys: string[]) => Promise<unknown>): Promise<void> {
  const p = spaces.projections;
  for (const r of rows) {
    const values = { slug: r.slug, tenant_id: uuidToBin(r.tenantId), business_id: r.businessId ? uuidToBin(r.businessId) : null, state: r.state, redirect_to: r.redirectTo };
    await p
      .insertInto('tenancy_business_slug')
      .values(values)
      .onDuplicateKeyUpdate({ tenant_id: values.tenant_id, business_id: values.business_id, state: values.state, redirect_to: values.redirect_to, updated_at: sql`CURRENT_TIMESTAMP(6)` })
      .execute();
  }
  await dropCache?.(rows.map((r) => globalKey('slug', r.slug)));
}

/** Reservas órfãs (sem negócio no schema do tenant nem onboarding pendente) há mais de 30 min. */
export async function purgeOrphanReservations(spaces: Pick<Spaces, 'platform' | 'tenant'>, now = new Date()): Promise<string[]> {
  const db = spaces.platform;
  const old = await db
    .selectFrom('tenancy_slug_registry')
    .select(['slug', 'tenant_id', 'business_id'])
    .where('state', '=', 'reserved')
    .where('reserved_at', '<', new Date(now.getTime() - ORPHAN_AFTER_MS))
    .limit(200)
    .execute();
  const removed: string[] = [];
  for (const r of old) {
    const pending = await db.selectFrom('tenancy_onboarding').select('state').where('slug', '=', r.slug).where('state', '=', 'pending').executeTakeFirst();
    if (pending) continue;
    const tenant = binToUuid(r.tenant_id);
    const active = await db.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', r.tenant_id).executeTakeFirst();
    let exists = false;
    if (active && active.state !== 'provisioning' && active.state !== 'provisioning_failed') {
      exists = Boolean(await spaces.tenant(tenant).selectFrom('tenancy_business').select('business_id').where('slug', '=', r.slug).executeTakeFirst());
    }
    if (exists) continue;
    await db.deleteFrom('tenancy_slug_registry').where('slug', '=', r.slug).where('state', '=', 'reserved').execute();
    removed.push(r.slug);
  }
  return removed;
}
